export const passwordMin = 12;
export const passwordMax = 128;
export const passwordRequirement = `Choose a password with ${passwordMin} to ${passwordMax} characters.`;

export function isValidPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length >= passwordMin && value.length <= passwordMax;
}
