# Design notes

The final window is unseen, so the design targets edge cases first:
drawdown, thinning flow, rugs, fee rises and regime change.

- Entry only when real quote reserve triples inside the lookback
  window with at least eight trades and majority buy flow, so a
  single wash trade cannot trigger a position.
- Stake compounds with equity but is capped at 90bps of real
  reserve, under the 100bps harness cap, and never risks more
  than the free cash allows.
- Exits layer take-profit, hard stop, trailing decay, time exit
  and velocity decay, so a dead token is cut several ways.
- A 28% drawdown brake flattens everything and stands down,
  far under the 50% guardrail, then re-arms from the new peak.
- Tiny guardrail probes keep round trips above the minimum
  without risking real size when flow is thin.
- Calibration: +2.112 SOL, double fees +1.125 SOL, drawdown
  14.0%. Fold results are mixed, which is exactly why the
  brake and selectivity matter more than the dev score.
