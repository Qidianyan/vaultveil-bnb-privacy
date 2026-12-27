import { checkRoute, quote } from "../intents/quote.ts";
try {
  console.log(await checkRoute());
  if (process.argv.includes("--quote")) {
    const minimum = await quote(100000000n, process.env.NEAR_PARTNER_KEY);
    console.log(
      "Dry quote confirmed, minimum output in micro-USDT",
      String(minimum),
    );
  }
} catch (error) {
  const status = String(error.message).match(/HTTP [0-9]{3}/)?.[0];
  console.error("NEAR check incomplete", status || error.name);
  process.exitCode = 1;
}
