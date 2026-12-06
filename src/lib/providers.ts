import type { AppConfig, ProviderConfig } from "../types";
import { t } from "../i18n";
import { isConfigured } from "./llm";

// Un modello si indica come "<id provider>::<id modello>". I riferimenti senza "::"
// (configurazioni e chat create con un solo provider) restano validi: si cerca il modello
// tra quelli disponibili, altrimenti si usa il primo provider configurato.

const SEP = "::";

export interface ModelOption {
  /** Riferimento salvato in chat, assistenti, attività e configurazione. */
  ref: string;
  id: string;
  providerId: string;
  providerName: string;
  context?: number;
}

export function modelRef(providerId: string, model: string): string {
  return providerId + SEP + model;
}

export function parseModelRef(ref: string): { providerId?: string; model: string } {
  const i = ref.indexOf(SEP);
  return i < 0 ? { model: ref } : { providerId: ref.slice(0, i), model: ref.slice(i + SEP.length) };
}

/** Provider usabile: configurato (URL base) e non spento con lo switch. */
export function isActive(provider: ProviderConfig): boolean {
  return isConfigured(provider) && !provider.disabled;
}

/** Provider attivi: solo questi danno modelli, in chat, attività, Telegram e riga di comando. */
export function configuredProviders(config: AppConfig): ProviderConfig[] {
  return config.providers.filter(isActive);
}

/** Elenco dei provider con quello indicato acceso o spento; acceso, il campo sparisce da config.json. */
export function setProviderEnabled(providers: ProviderConfig[], id: string, on: boolean): ProviderConfig[] {
  return providers.map((p) => {
    if (p.id !== id) return p;
    const { disabled: _, ...rest } = p;
    return on ? rest : { ...rest, disabled: true };
  });
}

export function hasProvider(config: AppConfig): boolean {
  return configuredProviders(config).length > 0;
}

export function providerLabel(p: ProviderConfig, index: number): string {
  return p.name.trim() || `Provider ${index + 1}`;
}

/** Provider e nome del modello da usare per un riferimento. */
export function resolveModel(ref: string, config: AppConfig, models: ModelOption[]): { provider: ProviderConfig; model: string } | null {
  if (!ref) return null;
  const { providerId, model } = parseModelRef(ref);
  const providers = configuredProviders(config);
  if (providerId !== undefined) {
    const provider = providers.find((p) => p.id === providerId);
    return provider ? { provider, model } : null;
  }
  const known = models.find((m) => m.id === model);
  const provider = (known && providers.find((p) => p.id === known.providerId)) ?? providers[0];
  return provider ? { provider, model } : null;
}

/** Provider del riferimento se esiste ma è spento con lo switch. */
export function disabledProvider(ref: string, config: AppConfig): ProviderConfig | undefined {
  const { providerId } = parseModelRef(ref);
  const p = providerId === undefined ? undefined : config.providers.find((x) => x.id === providerId);
  return p?.disabled ? p : undefined;
}

/** Perché un modello scelto non si può usare: provider spento con lo switch oppure non più configurato. */
export function modelUnavailable(ref: string, config: AppConfig): string {
  const off = disabledProvider(ref, config);
  if (off) return t.chat.providerOff(modelLabel(ref, config), providerLabel(off, config.providers.indexOf(off)));
  return t.chat.providerMissing(modelLabel(ref, config));
}

/** Riferimento nel formato attuale, così i vecchi valori coincidono con le voci dei menu. */
export function normalizeRef(ref: string, models: ModelOption[]): string {
  if (!ref || ref.includes(SEP)) return ref;
  return models.find((m) => m.id === ref)?.ref ?? ref;
}

/** Nome leggibile: il modello, più il provider quando ce n'è più di uno attivo o quando il suo è spento. */
export function modelLabel(ref: string, config: AppConfig): string {
  const { providerId, model } = parseModelRef(ref);
  if (providerId === undefined) return model;
  const i = config.providers.findIndex((p) => p.id === providerId);
  if (i < 0 || (configuredProviders(config).length < 2 && isActive(config.providers[i]))) return model;
  return `${model} · ${providerLabel(config.providers[i], i)}`;
}

/** Voci per i menu di scelta del modello: con più provider, raggruppate sotto il nome del provider (nell'ordine dei provider). */
export function modelOptions(models: ModelOption[], config: AppConfig, current?: string) {
  const many = configuredProviders(config).length > 1;
  const order = (m: ModelOption) => {
    const i = config.providers.findIndex((p) => p.id === m.providerId);
    return i < 0 ? config.providers.length : i;
  };
  const sorted = many ? [...models].sort((a, b) => order(a) - order(b)) : models;
  const options: { value: string; label: string; group?: string }[] = sorted.map((m) => ({ value: m.ref, label: m.id, group: many ? m.providerName : undefined }));
  const value = current ? normalizeRef(current, models) : "";
  if (value && !models.some((m) => m.ref === value)) options.unshift({ value, label: modelLabel(value, config) });
  return options;
}
