import { formatUnits } from "ethers";
import { settlement } from "./network.ts";

export function formatTestAmount(value: string | bigint) {
  const units = BigInt(value);
  if (units < 0n || units >= 1n << 64n) throw Error("Invalid test amount");
  return (
    formatUnits(units, settlement.decimals) +
    " " +
    settlement.symbol +
    " (testnet)"
  );
}
