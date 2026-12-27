export const token = "0xbD875FBC6048461f703691793049Da082CeF9e78";
export const executor = "0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08";
export const config = {
  chainId: 97,
  gatewayChainId: 10901,
  aclContractAddress: "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36",
  kmsContractAddress: "0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB",
  inputVerifierContractAddress: "0xDd378841F0125656b97818d9d371e1027Df4c424",
  verifyingContractAddressDecryption:
    "0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478",
  verifyingContractAddressInputVerification:
    "0x483b9dE06E4E4C7D35CCf5837A1668487406D955",
  relayerUrl: "https://relayer.testnet.zama.org",
};

// Host-chain configuration and sponsor assets. Gateway addresses stay in config.
export const protocolConfig = "0xC320dd3d4e15D8E4c20dff42fE09Aa936A88b3ED";
export const wrapperRegistry = "0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43";
export const underlying = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";

// Chain 97 only. Preserve both on-chain symbols, even in user-facing output.
export const settlement = {
  address: token,
  symbol: "cUSDCMock",
  standard: "ERC-7984",
  interfaceId: "0x4958f2a4",
  decimals: 6,
  base: {
    address: underlying,
    symbol: "USDCMock",
    standard: "ERC-20",
    decimals: 6,
  },
} as const;
