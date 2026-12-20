# Backlog

Open items not being worked on right now. Newest first.

- **Battery drain off the dock (20 Dec).** About 1 %/h was measured before the brain was unplugged and before
  firmware v7 stopped the 10 s radio resets. Measure again over a few days on v7 with the radio off (HA keeps the
  battery level history), then look at the Wi-Fi power policy (v5 LOW_LATENCY) and the poll rate if it is still high.
- **dev/prod switch, end to end (19 Dec).** `tools/brain-switch dev` / `prod` has not been tried with the remote on
  the NAS.
- **Home screen jiggle (19 Dec).** The Home screen occasionally shifts left and right. No element is out of bounds;
  cause unknown. Daniel is watching for it.
