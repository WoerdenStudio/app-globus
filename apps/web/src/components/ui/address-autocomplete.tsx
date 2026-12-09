'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, MapPin, Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import type { AddressSuggestion } from '@/lib/address-search';
import { motion, AnimatePresence } from 'framer-motion';

interface AddressAutocompleteProps {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Appelé quand l'utilisateur choisit une adresse dans la liste (à la place de onChange) */
  onSelect?: (suggestion: AddressSuggestion) => void;
  /** Affiche une coche verte : l'adresse a été choisie dans la liste */
  verified?: boolean;
  onBlur?: () => void;
  /** Message affiché quand la recherche ne trouve aucune adresse */
  noResultsText?: string;
  placeholder?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  multiline?: boolean;
}

export function AddressAutocomplete({
  id: propId,
  label,
  value,
  onChange,
  onSelect,
  verified,
  onBlur,
  noResultsText,
  placeholder,
  hint,
  error,
  required,
}: AddressAutocompleteProps) {
  const generatedId = useId();
  const id = propId ?? generatedId;
  const listId = `${id}-suggestions`;

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const [noResults, setNoResults] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();

  const searchAddresses = useCallback(async (query: string) => {
    if (query.length < 3) {
      setSuggestions([]);
      setOpen(false);
      setNoResults(false);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`/api/address-search?q=${encodeURIComponent(query)}`);
      const data = (await res.json()) as AddressSuggestion[];
      setSuggestions(data);
      setOpen(data.length > 0);
      setNoResults(data.length === 0);
      setHighlightIndex(-1);
    } catch {
      setSuggestions([]);
      setOpen(false);
      setNoResults(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Pendant la recherche ou quand la liste est ouverte, on n'affiche pas l'erreur :
  // l'utilisateur est justement en train de choisir son adresse
  const showError = Boolean(error) && !open && !loading;

  function handleInputChange(text: string) {
    onChange(text);
    if (text.length >= 3) setLoading(true);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => searchAddresses(text), 350);
  }

  function selectSuggestion(suggestion: AddressSuggestion) {
    if (onSelect) onSelect(suggestion);
    else onChange(suggestion.label);
    setOpen(false);
    setSuggestions([]);
    setNoResults(false);
    setHighlightIndex(-1);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!open || suggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((i) => (i < suggestions.length - 1 ? i + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((i) => (i > 0 ? i - 1 : suggestions.length - 1));
    } else if (e.key === 'Enter' && highlightIndex >= 0) {
      e.preventDefault();
      const selected = suggestions[highlightIndex];
      if (selected) selectSuggestion(selected);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div ref={containerRef} className="relative space-y-2">
      <Label htmlFor={id}>
        {label}
        {required && ' *'}
      </Label>

      <div className="relative">
        <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
        <Input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          value={value}
          placeholder={placeholder}
          className={cn('pl-9 pr-9', showError && 'border-destructive focus-visible:ring-destructive')}
          onChange={(e) => handleInputChange(e.target.value)}
          onFocus={() => {
            if (suggestions.length > 0) setOpen(true);
          }}
          onBlur={onBlur}
          onKeyDown={handleKeyDown}
          autoComplete="off"
        />
        {loading ? (
          <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
        ) : (
          verified && (
            <CheckCircle2
              className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-green-600"
              aria-label="Adresse vérifiée"
            />
          )
        )}
      </div>

      {hint && !showError && (
        <p className="text-xs text-muted-foreground">{hint}</p>
      )}

      {noResults && noResultsText && !loading && (
        <p className="text-sm text-muted-foreground">{noResultsText}</p>
      )}

      {showError && <p className="text-sm text-destructive">{error}</p>}

      <AnimatePresence>
        {open && suggestions.length > 0 && (
          <motion.ul
            id={listId}
            role="listbox"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="absolute z-50 mt-1 w-full rounded-md border bg-popover text-popover-foreground shadow-lg overflow-hidden"
          >
            {suggestions.map((suggestion, index) => (
              <li key={suggestion.id + index} role="option" aria-selected={index === highlightIndex}>
                <button
                  type="button"
                  className={cn(
                    'flex w-full items-start gap-2 px-3 py-2.5 text-left text-sm transition-colors',
                    index === highlightIndex
                      ? 'bg-accent text-accent-foreground'
                      : 'hover:bg-muted',
                  )}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectSuggestion(suggestion);
                  }}
                  onMouseEnter={() => setHighlightIndex(index)}
                >
                  <MapPin className="h-4 w-4 mt-0.5 shrink-0 opacity-60" />
                  <span>{suggestion.label}</span>
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}
