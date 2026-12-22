import type { ProgressionRule, WeightTier } from '../api/client';

export const DEFAULT_WEIGHT_TIERS: WeightTier[] = [
  { max_weight_kg: 10, increment_kg: 1 },
  { max_weight_kg: 30, increment_kg: 2 },
  { max_weight_kg: 100, increment_kg: 2.5 },
  { max_weight_kg: null, increment_kg: 5 },
];

export function resolveIncrementFromTiers(weightKg: number, tiers?: WeightTier[] | null): number {
  const list = tiers && tiers.length > 0 ? tiers : DEFAULT_WEIGHT_TIERS;
  const finite = list
    .filter((t): t is { max_weight_kg: number; increment_kg: number } => t.max_weight_kg !== null)
    .sort((a, b) => a.max_weight_kg - b.max_weight_kg);
  const catchAll = list.find((t) => t.max_weight_kg === null);

  for (const tier of finite) {
    if (weightKg <= tier.max_weight_kg) {
      return tier.increment_kg;
    }
  }
  return catchAll?.increment_kg ?? finite[finite.length - 1]?.increment_kg ?? 2.5;
}

export function getWeightStepForExercise(
  weightKg: number,
  category: string,
  exerciseName: string,
  rules: ProgressionRule[],
): number {
  const cat = (category || '').trim().toUpperCase();
  const ex = (exerciseName || '').trim().toUpperCase();

  const exact = rules.find(
    (r) => r.garmin_category === cat && r.garmin_exercise_name === ex && r.garmin_category !== '',
  );
  const catOnly = rules.find(
    (r) => r.garmin_category === cat && r.garmin_exercise_name === '' && r.garmin_category !== '',
  );
  const override = exact ?? catOnly;

  if (override) {
    return override.weight_tiers && override.weight_tiers.length > 0
      ? resolveIncrementFromTiers(weightKg, override.weight_tiers)
      : override.increment_kg;
  }

  const globalRule = rules.find((r) => r.garmin_category === '' && r.garmin_exercise_name === '');
  return resolveIncrementFromTiers(weightKg, globalRule?.weight_tiers);
}
