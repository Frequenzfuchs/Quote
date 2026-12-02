/**
 * Price check and price comparison data for the UI. The calculation lives in
 * @ava/core (pricecheck.ts); the views import it only through this file, so a
 * change of the core API touches one place.
 */
export {
  addBidder, removeBidder, renameBidder, setBidderPrice, applyBidderPrices, bidderPricesFromExcel,
  priceComparison, priceCheck, exportPriceComparisonXlsx, DEFAULT_DEVIATION_THRESHOLD,
} from "@ava/core";
export type {
  PriceComparison, PositionComparison, GroupComparison, BidderCell, BidderTotal,
  PriceCheckIssue, PriceCheckResult, PriceCheckSeverity, PriceCheckKind,
} from "@ava/core";

/** Threshold in percent kept per user session (shared by both views). */
let threshold: number | null = null;
export const getThreshold = (def: number) => threshold ?? def;
export const setThreshold = (v: number) => { threshold = v; };
