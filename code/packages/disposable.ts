import { BaseWallet, randomBytes, SigningKey } from "ethers";

// Ephemeral signers for input checks and quote preparation. No mnemonic,
// keystore export or recovery UI is needed for these disposable identities.
export function disposable() {
  return new BaseWallet(new SigningKey(randomBytes(32)));
}
