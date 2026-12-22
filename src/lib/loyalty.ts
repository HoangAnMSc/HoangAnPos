export function isValidLoyaltyPoints(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}
