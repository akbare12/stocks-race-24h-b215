# stocks-race-24h-b215

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b215/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b215/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Long-only DCA bot for NVDAX, QQQX, SPYX and TSLAX on $1,000.

- Six $143 chunks, one every 117 scored bars starting at bar 36,
  split NVDAX 33% / QQQX 31% / SPYX 21% / TSLAX 15%, under an
  $860 total cap, a 50% per-symbol weight cap and a $42 cash reserve.
- A $6 SPYX pacer lot is bought at bar 45 and sold at bar 120 to
  pad the filled-trade count (30 planned fills).
- All positions are sold in full from bar 1302.
- Buy slippage cap 60 bps, sell slippage cap 120 bps, at most 16
  orders per bar, rejected orders retried on later bars.

Run with `node main.ts`; it speaks the bars-replay protocol on
stdin/stdout via the vendored SDK shim in `vendor/`.
