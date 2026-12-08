import {
  DATA_ENCODING,
  DID_DELIMITER,
  DID_METHOD,
  DID_PREFIX,
  JSON_ENCODING,
  JWT_DELIMITER,
  JWT_ENCODING,
  JWT_IRIDIUM_ALG,
  JWT_IRIDIUM_TYP,
  KEY_PAIR_SEED_LENGTH,
  MULTICODEC_ED25519_BASE,
  MULTICODEC_ED25519_ENCODING,
  MULTICODEC_ED25519_HEADER,
  MULTICODEC_ED25519_LENGTH,
  decodeData,
  decodeIss,
  decodeJSON,
  decodeJWT,
  decodeSig,
  encodeData,
  encodeIss,
  encodeJSON,
  encodeJWT,
  encodeSig,
  generateKeyPair,
  signJWT as rawSignJWT,
  verifyJWT,
  type Keypair,
} from '@walletconnect/relay-auth-raw';
import { getSyncedUtcSeconds } from './clockSync.ts';

export type * from '@walletconnect/relay-auth-raw';

export {
  DATA_ENCODING,
  DID_DELIMITER,
  DID_METHOD,
  DID_PREFIX,
  JSON_ENCODING,
  JWT_DELIMITER,
  JWT_ENCODING,
  JWT_IRIDIUM_ALG,
  JWT_IRIDIUM_TYP,
  KEY_PAIR_SEED_LENGTH,
  MULTICODEC_ED25519_BASE,
  MULTICODEC_ED25519_ENCODING,
  MULTICODEC_ED25519_HEADER,
  MULTICODEC_ED25519_LENGTH,
  decodeData,
  decodeIss,
  decodeJSON,
  decodeJWT,
  decodeSig,
  encodeData,
  encodeIss,
  encodeJSON,
  encodeJWT,
  encodeSig,
  generateKeyPair,
  verifyJWT,
};

export async function signJWT(
  sub: string,
  aud: string,
  ttl: number,
  keyPair: Keypair,
  iat?: number
): Promise<string> {
  const syncedIat = typeof iat === 'number' && Number.isFinite(iat) ? iat : getSyncedUtcSeconds();
  return rawSignJWT(sub, aud, ttl, keyPair, syncedIat);
}
