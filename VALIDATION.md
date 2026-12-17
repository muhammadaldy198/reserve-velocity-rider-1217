# Validation

Method: kit pilot simulator on the calibration dataset, which is
not the dev grading slice and not the final window.

- Default churn parameters lost heavily and breached drawdown.
- Coarse sweep over velocity threshold, lookback and take-profit
  found a positive region around velocity 2, lookback 150.
- Selectivity sweep raised the velocity bar to 3, take-profit
  1.7 and stop 0.4: calibration +2.112 SOL, fills 449,
  mints 146, drawdown 14.0%.
- Double-fee stress stayed positive at +1.125 SOL, drawdown
  15.6%, which the earlier thinner-edge variant failed.
- Fold validation was mixed: -0.204, -0.154, +0.024 SOL on
  cumulative slices, so profit concentrates late in the
  calibration window. That is a regime risk, not a reason to
  chase the dev score.
- The shipped parameters therefore privilege survival:
  selective entry, capped compounding stake, layered exits
  and a 28% drawdown brake under the 50% guardrail.
- Temporary rank may drop. Hidden-window robustness is the
  objective the entry is built for.
