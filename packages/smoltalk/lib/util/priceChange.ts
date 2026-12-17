/** The rates of a registry entry that an announced price change can replace,
 *  from `date` (YYYY-MM-DD, UTC) on, such as the end of an introductory
 *  price. */
export type PriceChange = {
  date: string;
  inputTokenCost?: number;
  outputTokenCost?: number;
  cachedInputTokenCost?: number;
  cacheCreationInputTokenCost?: number;
  inputAudioTokenCost?: number;
  outputAudioTokenCost?: number;
};

/** `entry` with the rates that apply now: its own until the date of its
 *  `priceChange`, and the changed ones from then on. Every cost is worked
 *  out from these rates, so an introductory price stops being used once it
 *  ends. */
export function currentRates<T extends { priceChange?: PriceChange }>(entry: T): T {
  if (entry.priceChange === undefined) {
    return entry;
  }
  const { date, ...rates } = entry.priceChange;
  if (Date.now() < Date.parse(date)) {
    return entry;
  }
  const changed = Object.entries(rates).filter(([, rate]) => rate !== undefined);
  return { ...entry, ...Object.fromEntries(changed) };
}
