import { defineConfig } from "hardhat/config";
import runner from "@nomicfoundation/hardhat-node-test-runner";

export default defineConfig({
  plugins: [runner],
  paths: { artifacts: "./hardhat-artifacts", cache: "./hardhat-cache" },
  solidity: {
    version: "0.8.30",
    settings: {
      evmVersion: "cancun",
      viaIR: true,
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    rehearsal: { type: "edr-simulated", chainId: 97, hardfork: "cancun" },
  },
});
