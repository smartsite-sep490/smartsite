import { localizeMessage } from '../../i18n/messages';
import { vi, enUS } from 'date-fns/locale';
import { uiLanguage } from '../../i18n';
import { translate as tr } from '../../i18n';
import { useTranslation } from 'react-i18next';
import React, { useState, useId } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { DayPicker, type Labels } from 'react-day-picker';
import { format, parse, isValid } from 'date-fns';
import 'react-day-picker/style.css';
import { IconX } from '../icons';

// Native modal dialogs occupy the browser top layer; body portals sit behind them.
function usePopoverHost() {
  const [container, setContainer] = React.useState<HTMLElement | undefined>();
  const attachHost = React.useCallback((node: HTMLElement | null) => {
    setContainer(node?.closest('dialog') ?? undefined);
  }, []);
  return [container, attachHost] as const;
}

function calendarLabels(): Partial<Labels> {
  if (uiLanguage() !== 'vi') return {};
  const dayLabel: Labels['labelDayButton'] = (day, modifiers) => {
    const label = format(day, 'PPPP', { locale: vi });
    return [
      modifiers.today ? tr('calendar.today') : '',
      label,
      modifiers.selected ? tr('calendar.selected') : '',
    ]
      .filter(Boolean)
      .join(', ');
  };
  return {
    labelNav: () => tr('calendar.navigation'),
    labelNext: () => tr('calendar.next'),
    labelPrevious: () => tr('calendar.previous'),
    labelMonthDropdown: () => tr('calendar.month'),
    labelYearDropdown: () => tr('calendar.year'),
    labelDayButton: dayLabel,
    labelWeekNumber: (week) => tr('calendar.week', { count: week }),
  };
}

// ── Shared field base class ────────────────────────────────────────────────────
const FIELD_BASE =
  'w-full px-4 py-3 rounded-2xl border border-slate-200 bg-slate-50 text-sm font-semibold text-[#071A2B] placeholder-slate-400 outline-none transition-all duration-300 hover:border-slate-300 focus:border-[#071A2B] focus:bg-white focus:ring-4 focus:ring-[#071A2B]/5 shadow-sm';

// ── SmartInput ────────────────────────────────────────────────────────────────
export interface SmartInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: string;
  fieldRequired?: boolean;
  error?: string;
  size?: 'sm' | 'md';
}

export const SmartInput = React.forwardRef<HTMLInputElement, SmartInputProps>(
  (
    { label, fieldRequired, error, className = '', id: propId, type, size = 'md', ...props },
    ref,
  ) => {
    useTranslation();

    const fallbackId = useId();
    const id = propId ?? fallbackId;
    const [showPassword, setShowPassword] = useState(false);
    const isPassword = type === 'password';
    const inputType = isPassword ? (showPassword ? 'text' : 'password') : type;

    const baseClasses =
      size === 'sm'
        ? `w-full h-[34px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 placeholder-slate-400 outline-none transition-all duration-200 ease-out hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10 shadow-xs leading-tight ${
            isPassword ? 'pr-8' : ''
          }`
        : `${FIELD_BASE} ${isPassword ? 'pr-10' : ''}`;

    return (
      <div className="space-y-1.5">
        {label && (
          <label
            htmlFor={id}
            className="block text-[10px] font-bold uppercase tracking-wider text-slate-500"
          >
            {label}
            {fieldRequired && <span className="text-red-400 ml-1">*</span>}
          </label>
        )}
        <div className="relative">
          <input
            id={id}
            ref={ref}
            type={inputType}
            className={`${baseClasses} ${error ? 'border-red-300 focus:border-red-400 focus:ring-red-100' : ''} ${className}`}
            {...props}
          />
          {isPassword && (
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#071A2B] transition-colors focus:outline-none"
              tabIndex={-1}
            >
              {showPassword ? (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
                  <line x1="1" y1="1" x2="23" y2="23"></line>
                </svg>
              ) : (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                  <circle cx="12" cy="12" r="3"></circle>
                </svg>
              )}
            </button>
          )}
        </div>
        {error && <p className="text-[11px] text-red-500 font-medium">{localizeMessage(error)}</p>}
      </div>
    );
  },
);
SmartInput.displayName = 'SmartInput';

// ── SmartSelect ───────────────────────────────────────────────────────────────
export interface SmartSelectOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
  badge?: string;
  description?: string;
  disabled?: boolean;
}

export interface SmartSelectProps {
  label?: string;
  fieldRequired?: boolean;
  error?: string;
  placeholder?: string;
  options: SmartSelectOption[];
  value?: string;
  onChange?: (value: string) => void;
  className?: string;
  id?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md';
  searchable?: boolean;
  searchPlaceholder?: string;
  icon?: React.ReactNode;
  align?: 'start' | 'center' | 'end';
  /** Native form control used by SmartNativeSelect; the menu remains shared. */
  nativeControl?: React.ReactNode;
  nativeControlRef?: React.RefObject<HTMLSelectElement | null>;
}

type NativeSelectAttributes = React.SelectHTMLAttributes<HTMLSelectElement> & {
  'data-tour-anchor'?: string;
};

export function SmartSelect({
  label,
  fieldRequired,
  error,
  placeholder,
  options,
  value,
  onChange,
  className = '',
  id: propId,
  name,
  required,
  disabled = false,
  size = 'md',
  searchable = false,
  searchPlaceholder = tr('common.search'),
  icon,
  align = 'start',
  nativeControl,
  nativeControlRef,
}: SmartSelectProps) {
  useTranslation();
  const [popoverContainer, attachPopoverHost] = usePopoverHost();

  const fallbackId = useId();
  const id = propId ?? fallbackId;
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const menuId = useId();
  const menuRef = React.useRef<HTMLDivElement>(null);
  const interactedOutside = React.useRef(false);

  const selectedOption = options.find((opt) => opt.value === value);
  const Container = nativeControl ? 'span' : 'div';
  const nativeAttributes = React.isValidElement<NativeSelectAttributes>(nativeControl)
    ? nativeControl.props
    : undefined;

  const filteredOptions = React.useMemo(() => {
    if (!searchQuery.trim()) return options;
    const q = searchQuery.toLowerCase();
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.description && opt.description.toLowerCase().includes(q)) ||
        (opt.badge && opt.badge.toLowerCase().includes(q)),
    );
  }, [options, searchQuery]);

  const triggerClasses =
    size === 'sm'
      ? `w-full h-[34px] px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-800 outline-none transition-all duration-200 ease-out hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10 shadow-xs flex items-center justify-between cursor-pointer gap-2 ${
          error ? 'border-red-300 focus:border-red-400 focus:ring-red-100' : ''
        } ${!selectedOption && !placeholder ? 'text-[#94A3B8] font-normal' : ''} ${
          disabled ? 'opacity-50 cursor-not-allowed' : ''
        } ${className}`
      : `${FIELD_BASE} flex items-center justify-between text-left cursor-pointer w-full gap-2 ${
          error ? 'border-red-300 focus:border-red-400 focus:ring-red-100' : ''
        } ${!selectedOption ? 'text-[#94A3B8] font-normal' : ''} ${
          disabled ? 'opacity-50 cursor-not-allowed' : ''
        } ${className}`;

  return (
    <Container ref={attachPopoverHost} className={nativeControl ? 'contents' : 'space-y-1.5'}>
      {label && (
        <label
          htmlFor={id}
          className="block text-[10px] font-bold uppercase tracking-wider text-slate-500"
        >
          {label}
          {fieldRequired && <span className="text-red-400 ml-1">*</span>}
        </label>
      )}
      {name && <input type="hidden" name={name} value={value || ''} required={required} />}
      <Popover.Root
        open={open}
        onOpenChange={(nextOpen) => {
          if (disabled) return;
          setOpen(nextOpen);
          if (!nextOpen) setSearchQuery('');
        }}
      >
        {nativeControl ? (
          <Popover.Anchor asChild>
            <span
              data-select-for={nativeAttributes?.id}
              data-tour-anchor={nativeAttributes?.['data-tour-anchor']}
              style={nativeAttributes?.style}
              className={`${triggerClasses} relative min-w-0 focus-within:border-[#F66B17] focus-within:ring-2 focus-within:ring-[#F66B17]/15 has-[:disabled]:opacity-50 has-[:disabled]:cursor-not-allowed`}
              onClick={(event) => {
                if (disabled || nativeControlRef?.current?.matches(':disabled')) return;
                if (nativeControlRef?.current?.contains(event.target as Node)) return;
                event.preventDefault();
                nativeControlRef?.current?.focus();
                setOpen(!open);
                setSearchQuery('');
              }}
              onKeyDown={(event) => {
                if (
                  disabled ||
                  nativeControlRef?.current?.matches(':disabled') ||
                  event.defaultPrevented
                )
                  return;
                if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
                  event.preventDefault();
                  setOpen(true);
                }
              }}
            >
              {React.isValidElement<NativeSelectAttributes>(nativeControl)
                ? React.cloneElement(nativeControl, {
                    'aria-expanded': open,
                    'aria-controls': open ? menuId : undefined,
                    'aria-haspopup': 'listbox',
                    'aria-hidden': open || undefined,
                    'data-tour-anchor': undefined,
                    style: undefined,
                  })
                : nativeControl}
              <span
                className="flex min-w-0 w-full items-center justify-between gap-2"
                aria-hidden="true"
              >
                {/* Keep the selected display out of an enclosing label's text content. */}
                <span
                  className="truncate after:content-[attr(data-value)]"
                  data-select-value
                  data-value={selectedOption?.label ?? placeholder ?? tr('common.select_an_option')}
                />
                <IconChevDown open={open} />
              </span>
            </span>
          </Popover.Anchor>
        ) : (
          <Popover.Trigger asChild>
            <button id={id} type="button" disabled={disabled} className={triggerClasses}>
              <div className="flex items-center gap-2 truncate pr-1">
                {icon && <span className="shrink-0 text-slate-500">{icon}</span>}
                {selectedOption?.icon && <span className="shrink-0">{selectedOption.icon}</span>}
                <span className="truncate">
                  {selectedOption
                    ? selectedOption.label
                    : placeholder || tr('common.select_an_option')}
                </span>
              </div>
              <IconChevDown open={open} />
            </button>
          </Popover.Trigger>
        )}
        <Popover.Portal container={popoverContainer}>
          <Popover.Content
            side="bottom"
            sideOffset={6}
            align={align}
            collisionPadding={12}
            className="z-50 min-w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-24px)] rounded-xl border border-[#DCE6EF] bg-white shadow-[0_16px_48px_rgba(7,26,43,0.14)] p-1 overflow-hidden"
            style={{ outline: 'none' }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              interactedOutside.current = false;
              const menu = menuRef.current;
              const search = menu?.querySelector<HTMLInputElement>('input');
              const selected = menu?.querySelector<HTMLButtonElement>(
                '[data-smart-option][aria-selected="true"]:not(:disabled)',
              );
              (
                search ??
                selected ??
                menu?.querySelector<HTMLButtonElement>('[data-smart-option]:not(:disabled)')
              )?.focus();
            }}
            onCloseAutoFocus={
              nativeControl
                ? (event) => {
                    event.preventDefault();
                    if (!interactedOutside.current) nativeControlRef?.current?.focus();
                  }
                : undefined
            }
            onInteractOutside={() => {
              interactedOutside.current = true;
            }}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              setSearchQuery('');
            }}
          >
            <div
              ref={menuRef}
              onKeyDown={(event) => {
                if (event.key === 'Tab' && nativeControlRef?.current) {
                  // Continue the browser's tab order from the original form control.
                  // Stop Radix FocusScope from looping through the portaled options.
                  event.stopPropagation();
                  interactedOutside.current = true;
                  nativeControlRef.current.focus();
                  setOpen(false);
                  setSearchQuery('');
                  return;
                }
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                if (event.target instanceof HTMLInputElement && ['Home', 'End'].includes(event.key))
                  return;
                event.preventDefault();
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    '[data-smart-option]:not(:disabled)',
                  ),
                );
                if (!items.length) return;
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : event.key === 'ArrowDown'
                        ? (index + 1) % items.length
                        : (index - 1 + items.length) % items.length;
                items[next]?.focus();
              }}
            >
              {(searchable || options.length > 8) && (
                <div className="p-1.5 border-b border-slate-100 flex items-center gap-1.5 mb-1 bg-slate-50/80 rounded-lg">
                  <svg
                    className="w-3.5 h-3.5 text-slate-400 shrink-0"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <circle cx="7" cy="7" r="5" />
                    <path d="M11 11l3.5 3.5" strokeLinecap="round" />
                  </svg>
                  <input
                    type="text"
                    aria-label={searchPlaceholder}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={searchPlaceholder}
                    className="w-full bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400 font-medium"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label={tr('common.clear_search')}
                      onClick={() => setSearchQuery('')}
                      className="text-slate-400 hover:text-slate-600 p-0.5 rounded cursor-pointer"
                    >
                      <svg
                        className="w-3 h-3"
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                      >
                        <path d="M2 2l8 8M10 2L2 10" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                    </button>
                  )}
                </div>
              )}

              <div
                id={menuId}
                role="listbox"
                aria-label={
                  label || selectedOption?.label || placeholder || tr('common.select_an_option')
                }
                className="max-h-[260px] overflow-y-auto space-y-0.5 custom-scrollbar p-0.5"
              >
                {filteredOptions.length === 0 ? (
                  <div className="p-3 text-xs text-[#94A3B8] text-center">
                    {searchQuery
                      ? tr('common.no_matching_options')
                      : tr('common.no_options_available')}
                  </div>
                ) : (
                  filteredOptions.map((opt) => {
                    const isSelected = value === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-smart-option
                        disabled={opt.disabled}
                        onClick={() => {
                          onChange?.(opt.value);
                          setOpen(false);
                          setSearchQuery('');
                        }}
                        className={`w-full text-left px-3 py-2 text-xs rounded-lg transition-all flex items-center justify-between gap-2 cursor-pointer ${
                          isSelected
                            ? 'bg-[#071A2B] text-white font-bold shadow-xs'
                            : 'text-slate-800 hover:bg-[#F5F8FB] hover:text-[#071A2B] font-medium'
                        } ${opt.disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                          <div className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
                            <span>{opt.label}</span>
                            {opt.description && (
                              <span
                                className={`block text-[10px] ${
                                  isSelected ? 'text-slate-300' : 'text-slate-400'
                                }`}
                              >
                                {opt.description}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {opt.badge && (
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                                isSelected
                                  ? 'bg-white/20 text-white'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {opt.badge}
                            </span>
                          )}
                          {isSelected && (
                            <svg
                              className="w-3.5 h-3.5 text-[#F66B17] shrink-0"
                              viewBox="0 0 16 16"
                              fill="currentColor"
                            >
                              <path
                                fillRule="evenodd"
                                d="M12.416 3.376a.75.75 0 0 1 .208 1.04l-5 7.5a.75.75 0 0 1-1.154.114l-3-3a.75.75 0 0 1 1.06-1.06l2.353 2.353 4.493-6.739a.75.75 0 0 1 1.04-.208Z"
                                clipRule="evenodd"
                              />
                            </svg>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {error && <p className="text-[11px] text-red-500 font-medium">{localizeMessage(error)}</p>}
    </Container>
  );
}

// ── SmartCheckbox ─────────────────────────────────────────────────────────────
export interface SmartCheckboxProps {
  id?: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  description?: string;
}

export function SmartCheckbox({
  id: propId,
  label,
  checked,
  onChange,
  description,
}: SmartCheckboxProps) {
  useTranslation();

  const fallbackId = useId();
  const id = propId ?? fallbackId;
  return (
    <label htmlFor={id} className="group flex items-start gap-3 cursor-pointer select-none">
      <div className="relative mt-0.5 shrink-0">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only"
        />
        <div
          onClick={() => onChange(!checked)}
          className={`w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
            checked
              ? 'bg-[#071A2B] border-[#071A2B] shadow-[0_2px_8px_rgba(7,26,43,0.25)]'
              : 'bg-white border-[#DCE6EF] group-hover:border-[#607A96]'
          }`}
        >
          {checked && (
            <svg width="11" height="9" viewBox="0 0 11 9" fill="none">
              <path
                d="M1 4L4.2 7.5L10 1"
                stroke="white"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </div>
      </div>
      <div>
        <span className="text-xs font-semibold text-[#071A2B] leading-none">{label}</span>
        {description && <p className="text-[11px] text-[#607A96] mt-0.5">{description}</p>}
      </div>
    </label>
  );
}

// ── react-day-picker custom classNames ────────────────────────────────────────
const rdpClassNames: Partial<Record<string, string>> = {
  root: 'p-2',
  months: 'flex flex-col gap-2',
  month: 'space-y-1.5',
  month_caption: 'flex items-center justify-between px-1',
  caption_label: 'text-sm font-bold text-[#071A2B]',
  nav: 'flex items-center gap-1',
  button_previous:
    'p-1.5 rounded-lg hover:bg-[#F5F8FB] text-[#607A96] transition-colors cursor-pointer border border-transparent hover:border-[#DCE6EF]',
  button_next:
    'p-1.5 rounded-lg hover:bg-[#F5F8FB] text-[#607A96] transition-colors cursor-pointer border border-transparent hover:border-[#DCE6EF]',
  weeks: 'mt-0',
  weekdays: 'grid grid-cols-7 mb-0.5',
  weekday: 'text-[10px] font-bold text-[#94A3B8] text-center uppercase py-0.5',
  week: 'grid grid-cols-7 gap-0',
  day: 'h-7 w-8 flex items-center justify-center rounded-lg text-sm font-medium text-[#071A2B] cursor-pointer transition-all duration-200 hover:bg-[#F5F8FB] mx-auto aria-selected:bg-[#071A2B] aria-selected:text-white',
  day_button:
    'h-7 w-8 flex items-center justify-center rounded-lg text-sm font-medium text-inherit cursor-pointer transition-all duration-200 hover:bg-[#F5F8FB] hover:text-[#071A2B]',
  selected:
    'bg-[#071A2B] !text-white rounded-lg shadow-[0_2px_8px_rgba(7,26,43,0.25)] [&_button]:!text-white',
  today: 'font-black text-[#F66B17]',
  outside: 'text-[#94A3B8] opacity-40',
  disabled: 'opacity-25 cursor-not-allowed',
  hidden: 'invisible',
};

// ── Inline Mini Icons ─────────────────────────────────────────────────────────
function IconCalSm({ className = '' }: { className?: string }) {
  useTranslation();

  return (
    <svg className={`w-4 h-4 shrink-0 ${className}`} viewBox="0 0 16 16" fill="none">
      <rect
        x="1.5"
        y="2.5"
        width="13"
        height="12"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path d="M1.5 6.5h13" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      <path d="M5 1.5v2M11 1.5v2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      <circle cx="5.5" cy="10" r="0.8" fill="currentColor" />
      <circle cx="8" cy="10" r="0.8" fill="currentColor" />
      <circle cx="10.5" cy="10" r="0.8" fill="currentColor" />
    </svg>
  );
}
function IconChevDown({ open }: { open: boolean }) {
  useTranslation();

  return (
    <svg
      className={`w-4 h-4 shrink-0 text-[#607A96] transition-transform duration-300 ${open ? 'rotate-180' : ''}`}
      viewBox="0 0 14 14"
      fill="none"
    >
      <path
        d="M3.5 5.25L7 8.75L10.5 5.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
function IconClockSm({ className = '' }: { className?: string }) {
  useTranslation();

  return (
    <svg className={`w-4 h-4 shrink-0 ${className}`} viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.25" />
      <path
        d="M8 5v3l2 1.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ── SmartDatePicker (date only) ───────────────────────────────────────────────
export interface SmartDatePickerProps {
  label?: string;
  fieldRequired?: boolean;
  value: string; // YYYY-MM-DD
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string;
  id?: string;
  disablePast?: boolean;
  disabledWeekdays?: number[];
  min?: string;
  max?: string;
  clearable?: boolean;
  compact?: boolean;
  className?: string;
}

export function SmartDatePicker({
  label,
  fieldRequired,
  value,
  onChange,
  placeholder = tr('common.pick_a_date'),
  error,
  id: propId,
  disablePast = true,
  disabledWeekdays = [],
  min,
  max,
  clearable = false,
  compact = false,
  className = '',
}: SmartDatePickerProps) {
  useTranslation();
  const [popoverContainer, attachPopoverHost] = usePopoverHost();

  const fallbackId = useId();
  const id = propId ?? fallbackId;
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const parsed = value ? parse(value, 'yyyy-MM-dd', new Date()) : undefined;
  const validDate = parsed && isValid(parsed) ? parsed : undefined;
  const displayValue = validDate ? format(validDate, 'dd/MM/yyyy') : '';

  const handleSelect = (day: Date | undefined) => {
    if (!day && clearable) {
      onChange('');
      setOpen(false);
      return;
    }
    if (
      day &&
      (!disablePast || day >= today) &&
      !disabledWeekdays.includes(day.getDay()) &&
      (!min || format(day, 'yyyy-MM-dd') >= min) &&
      (!max || format(day, 'yyyy-MM-dd') <= max)
    ) {
      onChange(format(day, 'yyyy-MM-dd'));
      setOpen(false);
    }
  };

  const triggerClass = className
    ? className
    : compact
      ? `w-full min-w-[140px] px-3 py-2 rounded-xl border bg-white text-xs font-semibold text-[#071A2B] shadow-2xs hover:border-slate-300 focus:border-[#F66B17] focus:ring-2 focus:ring-orange-100 transition-all ${
          error ? 'border-red-300' : 'border-slate-200/90'
        }`
      : `${FIELD_BASE} ${error ? 'border-red-300' : ''}`;

  return (
    <div ref={attachPopoverHost} className={compact ? 'space-y-1' : 'space-y-1.5'}>
      {label && (
        <label
          htmlFor={id}
          className={
            compact
              ? 'block text-[10px] font-bold uppercase tracking-wider text-slate-500'
              : 'block text-[10px] font-bold uppercase tracking-[0.18em] text-[#607A96]'
          }
        >
          {label}
          {fieldRequired && <span className="text-red-400 ml-1">*</span>}
        </label>
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <div className="relative">
          <Popover.Trigger asChild>
            <button
              id={id}
              ref={triggerRef}
              type="button"
              aria-label={label}
              aria-required={fieldRequired || undefined}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? id + '-error' : undefined}
              className={`${triggerClass} flex items-center justify-between gap-1 text-left cursor-pointer ${
                !displayValue ? 'text-[#94A3B8] font-normal' : ''
              }`}
            >
              <span
                className={'flex min-w-0 items-center gap-2 ' + (clearable && value ? 'pr-7' : '')}
              >
                <IconCalSm />
                <span className="min-w-0 truncate">{displayValue || placeholder}</span>
              </span>
              <IconChevDown open={open} />
            </button>
          </Popover.Trigger>
          {clearable && Boolean(value) && (
            <button
              type="button"
              aria-label={label ? tr('calendar.clearField', { field: label }) : tr('common.clear')}
              onClick={() => {
                onChange('');
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className="absolute right-9 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-orange-600"
            >
              <IconX className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <Popover.Portal container={popoverContainer}>
          <Popover.Content
            side="bottom"
            sideOffset={8}
            align="start"
            collisionPadding={12}
            className="z-50 w-auto max-w-[calc(100vw-24px)] max-h-[var(--radix-popover-content-available-height)] overflow-auto rounded-2xl border border-[#DCE6EF] bg-white shadow-[0_16px_48px_rgba(7,26,43,0.14)]"
            style={{ outline: 'none' }}
          >
            <div>
              <DayPicker
                locale={uiLanguage() === 'vi' ? vi : enUS}
                labels={calendarLabels()}
                mode="single"
                captionLayout="dropdown"
                startMonth={new Date(today.getFullYear() - 100, 0, 1)}
                endMonth={new Date(today.getFullYear() + 30, 11, 1)}
                fixedWeeks
                showOutsideDays
                selected={validDate}
                defaultMonth={validDate}
                onSelect={handleSelect}
                disabled={[
                  ...(min ? [{ before: parse(min, 'yyyy-MM-dd', new Date()) }] : []),
                  ...(max ? [{ after: parse(max, 'yyyy-MM-dd', new Date()) }] : []),
                  ...(disablePast ? [{ before: today }] : []),
                  { dayOfWeek: disabledWeekdays },
                ]}
                classNames={rdpClassNames as Parameters<typeof DayPicker>[0]['classNames']}
              />
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {error && (
        <p id={id + '-error'} role="alert" className="text-sm text-[var(--semantic-red-text)]">
          {localizeMessage(error)}
        </p>
      )}
    </div>
  );
}

// ── SmartDateTimePicker ───────────────────────────────────────────────────────
// ── Time Helpers for Shadcn Luxury Time Selector ──────────────────────────────
function parseHHMM(timeStr: string) {
  const defaultRes = { hour12: 8, minute: 0, period: 'AM' as const };
  if (!timeStr) return defaultRes;
  const parts = timeStr.split(':');
  if (parts.length < 2) return defaultRes;
  let hh = parseInt(parts[0] ?? '8', 10);
  let mm = parseInt(parts[1] ?? '0', 10);
  if (isNaN(hh)) hh = 8;
  if (isNaN(mm)) mm = 0;

  const period: 'AM' | 'PM' = hh >= 12 ? 'PM' : 'AM';
  let hour12 = hh % 12;
  if (hour12 === 0) hour12 = 12;

  return { hour12, minute: mm, period };
}

function format24h(hour12: number, minute: number, period: 'AM' | 'PM') {
  let hh = hour12;
  if (period === 'PM' && hour12 < 12) {
    hh = hour12 + 12;
  } else if (period === 'AM' && hour12 === 12) {
    hh = 0;
  }
  const hhStr = String(hh).padStart(2, '0');
  const mmStr = String(minute).padStart(2, '0');
  return `${hhStr}:${mmStr}`;
}

function formatDisplayTime(timeStr: string) {
  const { hour12, minute, period } = parseHHMM(timeStr);
  const hStr = String(hour12).padStart(2, '0');
  const mStr = String(minute).padStart(2, '0');
  return `${hStr}:${mStr} ${period === 'AM' ? tr('time.am') : tr('time.pm')}`;
}

// ── LuxuryTimeSelector (Interactive 3-Column Shadcn Time Selector) ────────────
export interface LuxuryTimeSelectorProps {
  timeStr: string; // "HH:mm"
  onChange: (newTimeStr: string) => void;
  minuteStep?: number;
  embedded?: boolean;
}

export function LuxuryTimeSelector({
  timeStr,
  onChange,
  minuteStep = 1,
  embedded = false,
}: LuxuryTimeSelectorProps) {
  useTranslation();

  const { hour12, minute, period } = parseHHMM(timeStr);

  const selectedHourRef = React.useRef<HTMLButtonElement>(null);
  const selectedMinuteRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    selectedHourRef.current?.scrollIntoView?.({ block: 'nearest' });
    selectedMinuteRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  const hoursList = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const minutesList = Array.from({ length: Math.ceil(60 / minuteStep) }, (_, i) => i * minuteStep);
  if (!minutesList.includes(minute)) minutesList.push(minute);
  minutesList.sort((a, b) => a - b);

  const handleHourSelect = (h: number) => {
    onChange(format24h(h, minute, period));
  };

  const handleMinuteSelect = (m: number) => {
    onChange(format24h(hour12, m, period));
  };

  const handlePeriodSelect = (p: 'AM' | 'PM') => {
    onChange(format24h(hour12, minute, p));
  };

  const presets = [
    {
      get label() {
        return tr('common.08_00_am');
      },
      val: '08:00',
    },
    {
      get label() {
        return tr('common.12_00_pm');
      },
      val: '12:00',
    },
    {
      get label() {
        return tr('common.04_00_pm');
      },
      val: '16:00',
    },
    {
      get label() {
        return tr('common.08_00_pm');
      },
      val: '20:00',
    },
  ];

  return (
    <div
      data-slot="time-picker-panel"
      style={{ width: 'min(320px, calc(100vw - 24px))', maxWidth: '100%', boxSizing: 'border-box' }}
      className={`min-w-0 ${
        embedded
          ? 'p-2'
          : 'p-3 bg-white rounded-2xl border border-[#DCE6EF] shadow-[0_16px_48px_rgba(7,26,43,0.14)]'
      }`}
    >
      {/* Presets Header */}
      <div className="pb-2.5 mb-2.5 border-b border-[#F5F8FB] space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#607A96]">
            {tr('common.select_time_379c05')}
          </span>
          <span className="text-xs font-mono font-bold text-[#071A2B] bg-[#F5F8FB] px-2 py-0.5 rounded-md border border-[#DCE6EF]/60">
            {formatDisplayTime(timeStr)}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {presets.map((p) => (
            <button
              key={p.val}
              type="button"
              onClick={() => onChange(p.val)}
              className={`py-1 rounded-md text-[10px] font-bold transition-all cursor-pointer text-center ${
                timeStr === p.val
                  ? 'bg-[#071A2B] text-white shadow-xs'
                  : 'bg-[#F5F8FB] text-[#607A96] hover:bg-[#EBF1F6] hover:text-[#071A2B]'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* 3 Columns Layout: Hours | Minutes | AM/PM */}
      <div
        className="grid grid-cols-3 gap-2 text-center"
        style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
      >
        {/* Hours Column */}
        <div className="space-y-1">
          <span className="block text-[9px] font-bold uppercase tracking-wider text-[#94A3B8]">
            {tr('common.hour')}
          </span>
          <div className="max-h-36 overflow-y-auto custom-scrollbar space-y-1 pr-0.5">
            {hoursList.map((h) => {
              const isSelected = hour12 === h;
              return (
                <button
                  key={h}
                  ref={isSelected ? selectedHourRef : undefined}
                  type="button"
                  aria-label={tr('common.hour_value', { value1: String(h).padStart(2, '0') })}
                  aria-pressed={isSelected}
                  onClick={() => handleHourSelect(h)}
                  className={`w-full py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-[#071A2B] text-white shadow-xs'
                      : 'text-[#071A2B] hover:bg-[#F5F8FB]'
                  }`}
                >
                  {String(h).padStart(2, '0')}
                </button>
              );
            })}
          </div>
        </div>

        {/* Minutes Column */}
        <div className="space-y-1">
          <span className="block text-[9px] font-bold uppercase tracking-wider text-[#94A3B8]">
            {tr('common.minute')}
          </span>
          <div className="max-h-36 overflow-y-auto custom-scrollbar space-y-1 pr-0.5">
            {minutesList.map((m) => {
              const isSelected = minute === m;
              return (
                <button
                  key={m}
                  ref={isSelected ? selectedMinuteRef : undefined}
                  type="button"
                  aria-label={tr('common.minute_value', { value1: String(m).padStart(2, '0') })}
                  aria-pressed={isSelected}
                  onClick={() => handleMinuteSelect(m)}
                  className={`w-full py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-[#071A2B] text-white shadow-xs'
                      : 'text-[#071A2B] hover:bg-[#F5F8FB]'
                  }`}
                >
                  {String(m).padStart(2, '0')}
                </button>
              );
            })}
          </div>
        </div>

        {/* Period Column */}
        <div className="space-y-1">
          <span className="block text-[9px] font-bold uppercase tracking-wider text-[#94A3B8]">
            {tr('common.period')}
          </span>
          <div className="flex flex-col gap-1.5 pt-1">
            {(['AM', 'PM'] as const).map((p) => {
              const isSelected = period === p;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handlePeriodSelect(p)}
                  className={`w-full py-2 rounded-lg text-xs font-black tracking-wider transition-all cursor-pointer uppercase ${
                    isSelected
                      ? 'bg-[#F66B17] text-white shadow-xs'
                      : 'bg-[#F5F8FB] text-[#607A96] hover:bg-[#EBF1F6] hover:text-[#071A2B]'
                  }`}
                >
                  {p === 'AM' ? tr('time.am') : tr('time.pm')}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── SmartTimePicker (Standalone Time Picker Field) ─────────────────────────────
export interface SmartTimePickerProps {
  label?: string;
  fieldRequired?: boolean;
  value: string; // "HH:mm" e.g., "08:00"
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string;
  id?: string;
  className?: string;
  minuteStep?: number;
}

export function SmartTimePicker({
  label,
  fieldRequired,
  value,
  onChange,
  placeholder = tr('common.select_time'),
  error,
  id: propId,
  className = '',
  minuteStep = 1,
}: SmartTimePickerProps) {
  useTranslation();
  const [popoverContainer, attachPopoverHost] = usePopoverHost();

  const fallbackId = useId();
  const id = propId ?? fallbackId;
  const [open, setOpen] = useState(false);

  const displayVal = value ? formatDisplayTime(value) : '';

  return (
    <div ref={attachPopoverHost} className="space-y-1.5">
      {label && (
        <label
          htmlFor={id}
          className="block text-[10px] font-bold uppercase tracking-[0.18em] text-[#607A96]"
        >
          {label}
          {fieldRequired && <span className="text-red-400 ml-1">*</span>}
        </label>
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            id={id}
            type="button"
            className={`${FIELD_BASE} flex items-center justify-between text-left cursor-pointer ${
              error ? 'border-red-300' : ''
            } ${!displayVal ? 'text-[#94A3B8] font-normal' : ''} ${className}`}
          >
            <span className="flex items-center gap-2">
              <IconClockSm className="text-[#607A96]" />
              {displayVal || placeholder}
            </span>
            <IconChevDown open={open} />
          </button>
        </Popover.Trigger>
        <Popover.Portal container={popoverContainer}>
          <Popover.Content
            side="bottom"
            sideOffset={8}
            align="start"
            avoidCollisions={true}
            collisionPadding={12}
            className="z-50 overflow-y-auto overscroll-contain"
            aria-label={
              label
                ? tr('common.choose_value', { value1: label.toLowerCase() })
                : tr('common.choose_time')
            }
            style={{
              outline: 'none',
              maxHeight: 'var(--radix-popover-content-available-height)',
              width: 'min(320px, calc(100vw - 24px))',
              maxWidth: 'var(--radix-popover-content-available-width)',
            }}
          >
            <LuxuryTimeSelector
              timeStr={value || '08:00'}
              minuteStep={minuteStep}
              onChange={(newTime) => {
                onChange(newTime);
              }}
            />
            <Popover.Close asChild>
              <button
                type="button"
                className="mt-2 w-full rounded-xl bg-[#071A2B] px-3 py-2 text-xs font-bold text-white"
              >
                {tr('common.done')}
              </button>
            </Popover.Close>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {error && <p className="text-[11px] text-red-500 font-medium">{localizeMessage(error)}</p>}
    </div>
  );
}

// ── SmartDateTimePicker ───────────────────────────────────────────────────────
export interface SmartDateTimePickerProps {
  label?: string;
  fieldRequired?: boolean;
  value: string; // "YYYY-MM-DDTHH:mm:ss" or similar
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string;
  id?: string;
  disablePast?: boolean;
  minuteStep?: number;
  clearable?: boolean;
}

export function SmartDateTimePicker({
  label,
  fieldRequired,
  value,
  onChange,
  placeholder = tr('smart_form_controls.pick_date_time'),
  error,
  id: propId,
  disablePast = true,
  minuteStep = 1,
  clearable = false,
}: SmartDateTimePickerProps) {
  useTranslation();
  const [popoverContainer, attachPopoverHost] = usePopoverHost();

  const fallbackId = useId();
  const id = propId ?? fallbackId;
  const [open, setOpen] = useState(false);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const parsed = value ? new Date(value) : undefined;
  const validParsed = parsed && isValid(parsed) ? parsed : undefined;

  const [timeStr, setTimeStr] = useState<string>(() => {
    if (validParsed) return format(validParsed, 'HH:mm');
    return '08:00';
  });

  const displayValue = validParsed
    ? `${format(validParsed, 'dd MMM yyyy', { locale: uiLanguage() === 'vi' ? vi : enUS })}, ${formatDisplayTime(timeStr)}`
    : '';

  const selectedDay = validParsed
    ? new Date(validParsed.getFullYear(), validParsed.getMonth(), validParsed.getDate())
    : undefined;

  const handleSelectDay = (day: Date | undefined) => {
    if (!day || (disablePast && day < today)) return;
    const parts = timeStr.split(':').map(Number);
    const hh = parts[0] ?? 0;
    const mm = parts[1] ?? 0;
    const combined = new Date(day);
    combined.setHours(hh, mm, 0, 0);
    onChange(format(combined, "yyyy-MM-dd'T'HH:mm:ss"));
  };

  const handleTimeChange = (newTime: string) => {
    setTimeStr(newTime);
    if (validParsed) {
      const parts = newTime.split(':').map(Number);
      const hh = parts[0] ?? 0;
      const mm = parts[1] ?? 0;
      const combined = new Date(validParsed);
      combined.setHours(hh, mm, 0, 0);
      onChange(format(combined, "yyyy-MM-dd'T'HH:mm:ss"));
    }
  };

  return (
    <div ref={attachPopoverHost} className="space-y-1.5">
      {label && (
        <label
          htmlFor={id}
          className="block text-[10px] font-bold uppercase tracking-[0.18em] text-[#607A96]"
        >
          {label}
          {fieldRequired && <span className="text-red-400 ml-1">*</span>}
        </label>
      )}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            id={id}
            type="button"
            className={`${FIELD_BASE} flex items-center justify-between text-left cursor-pointer ${
              error ? 'border-red-300' : ''
            } ${!displayValue ? 'text-[#94A3B8] font-normal' : ''}`}
          >
            <span className="flex items-center gap-2">
              <IconCalSm />
              {displayValue || placeholder}
            </span>
            <IconChevDown open={open} />
          </button>
        </Popover.Trigger>
        <Popover.Portal container={popoverContainer}>
          <Popover.Content
            side="bottom"
            sideOffset={8}
            align="start"
            avoidCollisions={false}
            collisionPadding={12}
            className="z-50 w-auto max-w-[calc(100vw-24px)] max-h-[85vh] overflow-y-auto"
            style={{ outline: 'none' }}
          >
            <div className="bg-white rounded-2xl border border-[#DCE6EF] shadow-[0_16px_48px_rgba(7,26,43,0.14)] overflow-hidden p-1">
              <DayPicker
                locale={uiLanguage() === 'vi' ? vi : enUS}
                labels={calendarLabels()}
                mode="single"
                fixedWeeks
                showOutsideDays
                selected={selectedDay}
                defaultMonth={selectedDay}
                onSelect={handleSelectDay}
                disabled={disablePast ? { before: today } : undefined}
                classNames={rdpClassNames as Parameters<typeof DayPicker>[0]['classNames']}
              />
              {/* Luxury Time row */}
              <div className="border-t border-[#F5F8FB] pt-2 px-1 pb-1 bg-[#F9FAFC] rounded-b-xl flex justify-center">
                <LuxuryTimeSelector
                  timeStr={timeStr}
                  embedded
                  onChange={handleTimeChange}
                  minuteStep={minuteStep}
                />
              </div>
              {clearable && value && (
                <button
                  type="button"
                  className="w-full rounded-xl px-3 py-2 text-xs font-bold text-[#607A96] hover:bg-slate-100"
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                >
                  {tr('common.clear')}
                </button>
              )}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {error && <p className="text-[11px] text-red-500 font-medium">{localizeMessage(error)}</p>}
    </div>
  );
}
