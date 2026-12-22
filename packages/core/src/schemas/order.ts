import { z } from 'zod';
import {
  accessTypeSchema,
  INSURANCE_THRESHOLD_CHF,
  DECLARED_VALUE_MIN_CHF,
  PICKUP_OTHER_VALUE,
} from '../types/enums';
import type { OperatingHoursSettings } from '../types';
import { isDayClosed } from '../business/operatingHours';
import { isValidTimeSlot } from '../business/timeSlots';
import { isWithinCutoff } from '../business/cutoff';
import { isValidPhoneNumber } from '../business/phone';
import { MAX_PACKAGE_WEIGHT_KG } from '../business/packageFormats';
import { hasStreetNumber } from '../business/swissAddress';
import type { CutoffSettings } from '../types';

/**
 * Schéma d'UN colis.
 * Chaque commande contient désormais une liste de colis (au moins un).
 * La description et le poids sont facultatifs ; le numéro sac/colis est obligatoire.
 */
export const packageItemSchema = z.object({
  // Format choisi (carton-s, isotherme-l, autre…). Facultatif pour les anciennes commandes.
  package_type: z.string().optional(),
  // Relie plusieurs numéros de sac qui forment le même colis (quantité × N).
  line_id: z.string().optional(),
  // Numéro du sac / colis — obligatoire
  bag_number: z.string().trim().min(1, 'order.validation.bagNumberRequired'),
  // Contenu du colis — facultatif
  description: z.string().optional(),
  // Poids en kg — obligatoire et strictement positif
  weight: z
    .coerce
    .number({ invalid_type_error: 'order.validation.packageWeightRequired' })
    .positive('order.validation.packageWeightRequired')
    .max(MAX_PACKAGE_WEIGHT_KG, 'order.validation.packageWeightTooHeavy'),
  // Dimensions (texte libre, ex: 30×20×15 cm) — facultatif
  dimensions: z.string().optional(),
  // Caractéristiques — facultatives
  fragile: z.boolean().default(false),
  perishable: z.boolean().default(false),
  goods_photo_url: z.string().optional(),
});

export type PackageItemData = z.infer<typeof packageItemSchema>;

/** Schéma de base pour une commande (formulaire) */
export const orderFormSchema = z
  .object({
    // Départ
    pickup_location_id: z.string().min(1, 'order.validation.pickupRequired'),
    pickup_address_custom: z.string().optional(),

    // Destination
    delivery_address: z.string().min(1, 'order.validation.deliveryRequired'),
    // Vrai seulement si l'adresse a été choisie dans la liste de suggestions
    // (donc trouvée sur la carte). Le serveur revérifie à l'envoi.
    delivery_address_verified: z.boolean().default(false),
    access_type: z.string().min(1, 'order.validation.accessTypeRequired'),
    access_detail: z.string().optional(),
    is_hotel: z.boolean().default(false),
    is_villa_or_arcade: z.boolean().default(false),
    hotel_name: z.string().optional(),
    hotel_room_number: z.string().optional(),

    // Étage obligatoire sauf livraison en hôtel
    floor: z.string().optional(),
    client_name: z.string().min(1, 'order.validation.clientNameRequired'),
    // Facultatif — entreprise du destinataire
    client_company: z.string().optional(),
    client_phone: z.string().min(1, 'order.validation.clientPhoneRequired'),
    // Obligatoire — date & créneau
    requested_date: z.string().min(1, 'order.validation.dateRequired'),
    requested_time_slot: z.string().min(1, 'order.validation.timeSlotRequired'),
    time_slot_notes: z.string().optional(),
    // Facultatif
    leave_at_door: z.boolean().default(false),
    special_instructions: z.string().optional(),

    // Obligatoire — au moins un colis
    packages: z.array(packageItemSchema).min(1, 'order.validation.packagesRequired'),

    // Assurance — pour la commande complète (tous les colis ensemble)
    // Case « + de 1'000 CHF » — uniquement pour le formulaire
    value_over_1000: z.boolean().default(false),
    declared_value_chf: z.coerce.number().nonnegative().optional().or(z.literal('')),
    extra_insurance: z.boolean().default(false),

    // Obligatoire — nom et prénom du collaborateur Globus qui programme la livraison
    ordered_by_name: z
      .string()
      .trim()
      .min(1, 'order.validation.orderedByRequired')
      .regex(/\S+\s+\S+/, 'order.validation.orderedByFullName'),

    // Tarif (peut être ajusté manuellement)
    price_chf: z.coerce.number().nonnegative().optional(),
  })
  .superRefine((data, ctx) => {
    // Type d'accès — valeur valide requise
    if (!accessTypeSchema.safeParse(data.access_type).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.accessTypeRequired',
        path: ['access_type'],
      });
    }

    // Adresse de livraison : un numéro de rue est obligatoire
    if (data.delivery_address?.trim() && !hasStreetNumber(data.delivery_address)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.streetNumberRequired',
        path: ['delivery_address'],
      });
    }

    // Adresse de livraison : elle doit exister (choisie dans les suggestions)
    if (data.delivery_address?.trim() && !data.delivery_address_verified) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.addressNotVerified',
        path: ['delivery_address'],
      });
    }

    // Lieu « Autres » → lieu à préciser obligatoire (texte libre)
    if (data.pickup_location_id === PICKUP_OTHER_VALUE) {
      if (!data.pickup_address_custom?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'order.validation.customPickupRequired',
          path: ['pickup_address_custom'],
        });
      }
    }

    // Détail d'accès obligatoire sauf accès libre
    if (data.access_type !== 'acces_libre' && !data.access_detail?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.accessDetailRequired',
        path: ['access_detail'],
      });
    }

    // Hôtel → nom et numéro de chambre obligatoires
    if (data.is_hotel && !data.hotel_name?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.hotelNameRequired',
        path: ['hotel_name'],
      });
    }

    if (data.is_hotel && !data.hotel_room_number?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.hotelRoomRequired',
        path: ['hotel_room_number'],
      });
    }

    // Étage obligatoire sauf si livraison en hôtel
    if (!data.is_hotel && !data.floor?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.floorRequired',
        path: ['floor'],
      });
    }

    // Téléphone du destinataire : si renseigné, vérifier le nombre de chiffres
    if (data.client_phone?.trim() && !isValidPhoneNumber(data.client_phone)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.invalidPhone',
        path: ['client_phone'],
      });
    }

    // Valeur déclarée de la commande : si « + de 1'000 CHF » est coché,
    // le montant est obligatoire (min. 1'000)
    const declaredValue =
      data.value_over_1000 && typeof data.declared_value_chf === 'number'
        ? data.declared_value_chf
        : null;
    if (data.value_over_1000 && (declaredValue == null || declaredValue < DECLARED_VALUE_MIN_CHF)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.declaredValueMin',
        path: ['declared_value_chf'],
      });
    }

    if (declaredValue != null && declaredValue > INSURANCE_THRESHOLD_CHF && !data.extra_insurance) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'order.validation.extraInsuranceRecommended',
        path: ['extra_insurance'],
      });
    }
  });

export type OrderFormData = z.infer<typeof orderFormSchema>;

/** Contexte de validation pour date/créneau */
export interface OrderValidationContext {
  operatingHours: OperatingHoursSettings;
  cutoffs: CutoffSettings;
  now?: Date;
}

/** Schéma complet avec validation date/créneau */
export function createOrderFormSchemaWithContext(ctx: OrderValidationContext) {
  return orderFormSchema.superRefine((data, zodCtx) => {
    const now = ctx.now ?? new Date();

    if (data.requested_date) {
      const date = new Date(data.requested_date + 'T12:00:00');

      // Date de livraison sur un jour coché « Fermé » (ex. dimanche par défaut)
      if (isDayClosed(date, ctx.operatingHours)) {
        zodCtx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'order.validation.dayClosed',
          path: ['requested_date'],
        });
      }

      if (!isWithinCutoff(now, date, ctx.cutoffs)) {
        zodCtx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'order.validation.cutoffExceeded',
          path: ['requested_date'],
        });
      }

      if (data.requested_time_slot) {
        if (!isValidTimeSlot(date, data.requested_time_slot, ctx.operatingHours, now)) {
          zodCtx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'order.validation.invalidTimeSlot',
            path: ['requested_time_slot'],
          });
        }
      }
    }
  });
}

/** Schéma pour la création en base */
export const orderInsertSchema = z.object({
  pickup_location_id: z.string().uuid().nullable(),
  pickup_address_custom: z.string().nullable(),
  delivery_address: z.string().min(1),
  access_type: accessTypeSchema,
  access_detail: z.string().nullable(),
  is_hotel: z.boolean(),
  is_villa_or_arcade: z.boolean(),
  hotel_name: z.string().nullable(),
  hotel_room_number: z.string().nullable(),
  floor: z.string().nullable(),
  client_name: z.string().nullable(),
  client_company: z.string().nullable().optional(),
  client_phone: z.string().nullable(),
  ordered_by_name: z.string().nullable().optional(),
  requested_date: z.string().nullable(),
  requested_time_slot: z.string().nullable(),
  time_slot_notes: z.string().nullable(),
  leave_at_door: z.boolean(),
  special_instructions: z.string().nullable(),
  packages: z.array(packageItemSchema),
  declared_value_chf: z.number().nullable(),
  extra_insurance: z.boolean(),
  price_chf: z.number().nullable(),
  created_by: z.string().uuid(),
});

export type OrderInsertData = z.infer<typeof orderInsertSchema>;
