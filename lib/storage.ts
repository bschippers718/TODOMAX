import AsyncStorage from '@react-native-async-storage/async-storage';

const KEYS = {
  TASKS: '@todomax_tasks',
  SETTINGS: '@todomax_settings',
  SHUFFLE_BAG: '@todomax_shuffle_bag',
  STREAK: '@todomax_streak',
  OWNED_PACKS: '@todomax_owned_packs',
  COLLECTION: '@todomax_collection',
  SCORE: '@todomax_score',
  /** Set once steps made before build 13 have been given their stop's colour. */
  STEP_LINES: '@todomax_step_lines',
} as const;

export async function loadJSON<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function saveJSON<T>(key: string, value: T): Promise<void> {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // silently fail on storage errors
  }
}

export { KEYS };
