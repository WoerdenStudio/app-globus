import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { Order } from '@globus/core/types';
import { notFound } from 'next/navigation';
import { getActivePickupLocations, getShowPricingEnabled } from '@globus/core/supabase';
import { getLogtechClient } from '@globus/core/integrations';
import {
  formatKgLabel,
  getOrderInsurance,
  isOutOfTariffZone,
  packagesInDisplayOrder,
  resolveGoodsPhotoSignedUrl,
  summarizePackage,
  totalBilledWeightKg,
} from '@globus/core/business';
import { requireAuth } from '@/lib/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { PrintButton } from '@/components/orders/print-button';
import { DuplicateOrderButton } from '@/components/orders/duplicate-order-button';
import { PriceHiddenHint, PriceOutOfZoneCall } from '@/components/orders/price-hidden-hint';
import { formatCHF, formatDate, formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  const { supabase } = await requireAuth(locale);
  const t = await getTranslations('order');

  const [{ data: orderData }, pickupLocations, showPricing] = await Promise.all([
    supabase.from('orders').select('*').eq('id', id).single(),
    getActivePickupLocations(supabase),
    getShowPricingEnabled(supabase),
  ]);

  const order = orderData as Order | null;

  if (!order) notFound();

  const pickupLabel = order.pickup_address_custom
    ? order.pickup_address_custom
    : pickupLocations.find((l) => l.id === order.pickup_location_id)?.label ?? '—';

  // Compatibilité : si la commande a été créée avant la mise à jour « multi-colis »,
  // on reconstruit un colis unique à partir des anciens champs.
  const packages = packagesInDisplayOrder(
    order.packages && order.packages.length > 0
      ? order.packages
      : [
          {
            bag_number: null,
            description: '',
            weight: order.weight ?? 0,
            dimensions: order.dimensions ?? null,
            fragile: order.fragile ?? false,
            perishable: order.perishable ?? false,
            goods_photo_url: order.goods_photo_url ?? null,
          },
        ],
  );
  const insurance = getOrderInsurance(order);

  const packagesWithPhotoUrls = await Promise.all(
    packages.map(async (pkg) => ({
      ...pkg,
      goods_photo_display_url: await resolveGoodsPhotoSignedUrl(supabase, pkg.goods_photo_url),
    })),
  );

  // Statut d'acceptation côté Vélopostale (Logtech). On interroge l'API seulement
  // si un vrai UUID Logtech existe (les références « STUB- » sont des simulations).
  // Sans référence Logtech, la commande n'est jamais arrivée dans Polypheme.
  let logtechAcceptance: 'accepted' | 'pending' | 'unavailable' | 'notSent' | null = null;
  if (!order.logtech_ref) {
    logtechAcceptance = 'notSent';
  } else if (!order.logtech_ref.startsWith('STUB-')) {
    try {
      const status = await getLogtechClient({
        apiKey: process.env.LOGTECH_API_KEY,
        baseUrl: process.env.LOGTECH_API_URL,
      }).getOrderStatus(order.logtech_ref);
      logtechAcceptance = status === 'accepted' ? 'accepted' : 'pending';
    } catch {
      logtechAcceptance = 'unavailable';
    }
  }

  const logtechBadgeVariant: Record<string, 'secondary' | 'success' | 'warning' | 'destructive'> = {
    accepted: 'success',
    pending: 'warning',
    unavailable: 'secondary',
    notSent: 'destructive',
  };

  function Row({ label, value }: { label: string; value: string | null | undefined }) {
    if (!value) return null;
    return (
      <div className="flex justify-between py-2 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium text-right max-w-[60%]">{value}</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Barre d'actions — non imprimée */}
      <div className="flex items-center justify-between no-print">
        <Button variant="outline" asChild>
          <Link href={`/${locale}/orders`}>← {t('historyTitle')}</Link>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <DuplicateOrderButton
            locale={locale}
            order={order}
            basePriceChf={order.price_chf ?? 25}
          />
          <PrintButton />
        </div>
      </div>

      {/* Zone imprimable — la fiche de livraison complète */}
      <div className="print-area space-y-6">
        {/* En-tête visible uniquement à l'impression */}
        <div className="print-only">
          <h2 className="text-xl font-bold">Globus Livraison — Fiche de livraison</h2>
          <Separator className="my-2" />
        </div>

        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">{t('detailTitle')}</h1>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {logtechAcceptance && (
              <Badge variant={logtechBadgeVariant[logtechAcceptance]}>
                {t(`logtech.${logtechAcceptance}`)}
              </Badge>
            )}
          </div>
        </div>

        <Card>
        <CardHeader>
          <CardTitle className="text-lg">{t('sections.pickup')}</CardTitle>
        </CardHeader>
        <CardContent>
          <Row label={t('fields.pickupLocation')} value={pickupLabel} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">{t('sections.delivery')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-0">
          <Row label={t('fields.clientName')} value={order.client_name} />
          <Row label={t('fields.clientCompany')} value={order.client_company} />
          <Row label={t('fields.clientPhone')} value={order.client_phone} />
          <Row label={t('fields.deliveryAddress')} value={order.delivery_address} />
          <Row label={t('fields.isVillaOrArcade')} value={order.is_villa_or_arcade ? 'Oui' : null} />
          <Row label={t('fields.floor')} value={order.floor} />
          <Row label={t('fields.accessType')} value={t(`accessTypes.${order.access_type}`)} />
          <Row label={t('fields.accessDetail')} value={order.access_detail} />
          {order.is_hotel && <Row label={t('fields.hotelName')} value={order.hotel_name} />}
          {order.is_hotel && <Row label={t('fields.hotelRoom')} value={order.hotel_room_number} />}
          <Row label={t('fields.leaveAtDoor')} value={order.leave_at_door ? 'Oui' : null} />
          <Row label={t('fields.specialInstructions')} value={order.special_instructions} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">{t('sections.scheduling')}</CardTitle>
        </CardHeader>
        <CardContent>
          <Row label={t('fields.requestedDate')} value={formatDate(order.requested_date)} />
          <Row label={t('fields.requestedTimeSlot')} value={order.requested_time_slot} />
          <Row label={t('fields.timeSlotNotes')} value={order.time_slot_notes} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">{t('sections.characteristics')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {packagesWithPhotoUrls.map((pkg, index) => {
            const summary = summarizePackage(pkg);
            return (
            <div key={index} className="rounded-lg border border-border p-4">
              <p className="font-semibold text-sm mb-2">
                {summary.formatLabel ?? t('fields.packageTitle', { number: index + 1 })}
              </p>
              <Row label={t('fields.bagNumber')} value={pkg.bag_number} />
              <Row label={t('fields.packageDescription')} value={pkg.description} />
              <Row label={t('fields.packageFormat')} value={summary.formatLabel} />
              <Row
                label={t('fields.weight')}
                value={summary.actualKg > 0 ? formatKgLabel(summary.actualKg) : null}
              />
              <Row
                label={t('fields.iataWeight')}
                value={summary.iataKg > 0 ? formatKgLabel(summary.iataKg) : null}
              />
              <Row
                label={t('fields.billedWeight')}
                value={summary.billedKg > 0 ? formatKgLabel(summary.billedKg) : null}
              />
              <Row label={t('fields.dimensions')} value={pkg.dimensions} />
              <Row label={t('fields.fragile')} value={pkg.fragile ? 'Oui' : null} />
              <Row label={t('fields.perishable')} value={pkg.perishable ? 'Oui' : null} />
              {pkg.goods_photo_display_url && (
                <div className="pt-2">
                  <p className="text-sm text-muted-foreground mb-2">{t('fields.goodsPhoto')}</p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={pkg.goods_photo_display_url}
                    alt="Photo marchandise"
                    className="max-w-xs rounded-md border"
                  />
                </div>
              )}
            </div>
            );
          })}
          <Row
            label={t('packages.totalWeight')}
            value={formatKgLabel(totalBilledWeightKg(packages))}
          />
          {/* Assurance de la commande complète */}
          <Row
            label={t('fields.declaredValue')}
            value={insurance.declaredValueChf != null ? formatCHF(insurance.declaredValueChf) : null}
          />
          <Row label={t('fields.extraInsurance')} value={insurance.extraInsurance ? 'Oui' : null} />
        </CardContent>
      </Card>

        <Card>
          <CardContent className="pt-6">
            <Separator className="mb-4" />
            <Row label={t('fields.orderedByShort')} value={order.ordered_by_name} />
            {showPricing &&
              (order.price_chf == null || isOutOfTariffZone(order.delivery_address) ? (
                <div className="space-y-1 py-2">
                  <span className="text-sm text-muted-foreground">{t('fields.price')}</span>
                  {isOutOfTariffZone(order.delivery_address) ? (
                    <PriceOutOfZoneCall message={t('pricing.hiddenOutOfZoneHint')} />
                  ) : (
                    <PriceHiddenHint label={t('pricing.hiddenOutOfZone')} />
                  )}
                </div>
              ) : (
                <Row label={t('fields.price')} value={formatCHF(order.price_chf)} />
              ))}
            <Row label={t('fields.createdAt')} value={formatDateTime(order.created_at)} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
