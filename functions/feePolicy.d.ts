// Types for feePolicy.js, so the TypeScript site and app can import the same file.
export declare const FEE_POLICY: Readonly<{
  currency: 'gbp';
  listingFeeMinor: number;
  monthlyFeeMinor: number;
  newClientPercent: number;
  newClientCapMinor: number;
  repeatClientPercent: number;
  venuePaysCardFee: boolean;
}>;
export declare const FEE_PROMISE: string;
export declare function commissionMinor(amountMinor: number, opts: { newClient: boolean }): number;
export declare function venuePayout(args: { keptMinor: number; newClient: boolean; cardFeeMinor?: number }): {
  keptMinor: number;
  commissionMinor: number;
  cardFeeMinor: number;
  payoutMinor: number;
};
