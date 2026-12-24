# Backlog

Open items not being worked on right now. Newest first.

- **NanEye camera: parked 23 Dec (the owner).** iCE40LP1K bitstream loaded at boot, then powered off; no frame-reading
  code; data link to the STM32 unknown. Stage 0 if ever: decode the bitstream offline with IceStorm. Never remove
  `/rom/Naneye_top_bitmap.bin.gz` (boot loops).
- **Battery drain off the dock (20 Dec).** About 1 %/h was measured before the brain was unplugged and before
  firmware v7 stopped the 10 s radio resets. Measure again over a few days on v7 with the radio off (HA keeps the
  battery level history), then look at the Wi-Fi power policy (v5 LOW_LATENCY) and the poll rate if it is still high.
- **dev/prod switch, end to end (19 Dec).** `tools/brain-switch dev` / `prod` has not been tried with the remote on
  the NAS.
- **Home screen jiggle (19 Dec).** The Home screen occasionally shifts left and right. No element is out of bounds;
  cause unknown. The owner is watching for it. 23 Dec: the live picture's whole-screen wobble may be the same thing
  (a panel scan-out slip under memory load); see FIRMWARE-V16.md section 7 and its presets. Later on 23 Dec: an LTDC
  FIFO underrun (our whole UI is on the top layer, redrawn every frame), FIRMWARE-V19.md: v19 uploads each underrun and
  takes a DMA2D gap; the Home jiggle should go with the same gap. 24 Dec: the gap did not help; the wobble's step is
  the slab class step of the frame's copy, and v20 (built, not installed) swaps the frame in instead: FIRMWARE-V20.md.
