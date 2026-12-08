import { ethers } from 'ethers';

export const DEAD_BURN_ADDRESS = '0x000000000000000000000000000000000000dEaD';

export class AddressValidationError extends Error {
  readonly statusCode = 400;
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'AddressValidationError';
    this.field = field;
  }
}

export function isZeroOrBurnAddress(address: string): boolean {
  if (!ethers.isAddress(address)) return true;
  const checksum = ethers.getAddress(address);
  return checksum === ethers.ZeroAddress || checksum === DEAD_BURN_ADDRESS;
}

/**
 * Validates a required EVM address. Rejects missing, empty, malformed, or disallowed zero addresses.
 * Never falls back to any default contract or lending pool address.
 */
export function validateRequiredAddress(
  raw: unknown,
  fieldName: string,
  options: { allowZero?: boolean; disallowBurn?: boolean } = {}
): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new AddressValidationError(fieldName, `${fieldName} is required and must be a valid 0x EVM address.`);
  }
  const trimmed = raw.trim();
  if (!ethers.isAddress(trimmed)) {
    throw new AddressValidationError(fieldName, `Invalid ${fieldName} address: "${trimmed}".`);
  }
  const checksum = ethers.getAddress(trimmed);
  if (!options.allowZero && checksum === ethers.ZeroAddress) {
    throw new AddressValidationError(fieldName, `${fieldName} cannot be the zero address.`);
  }
  if (options.disallowBurn && checksum === DEAD_BURN_ADDRESS) {
    throw new AddressValidationError(fieldName, `${fieldName} cannot be the burn address (${DEAD_BURN_ADDRESS}).`);
  }
  return checksum;
}

/**
 * Validates an optional EVM address.
 * - If omitted or empty string, returns checksummed `fallback`.
 * - If provided and invalid (malformed or disallowed zero), throws `AddressValidationError` instead of falling back.
 */
export function validateOptionalAddress(
  raw: unknown,
  fieldName: string,
  fallback: string,
  options: { allowZero?: boolean } = {}
): string {
  if (raw === undefined || raw === null) {
    return ethers.getAddress(fallback);
  }
  if (typeof raw !== 'string') {
    throw new AddressValidationError(fieldName, `${fieldName} must be a 0x EVM address string.`);
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return ethers.getAddress(fallback);
  }
  if (!ethers.isAddress(trimmed)) {
    throw new AddressValidationError(fieldName, `Invalid ${fieldName} address: "${trimmed}".`);
  }
  const checksum = ethers.getAddress(trimmed);
  if (!options.allowZero && checksum === ethers.ZeroAddress) {
    throw new AddressValidationError(fieldName, `${fieldName} cannot be the zero address.`);
  }
  return checksum;
}
