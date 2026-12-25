# Setting this up (for a new house)

This is the short checklist. [GETTING-STARTED.md](GETTING-STARTED.md) has the same steps with the reasons and a
troubleshooting section, and [REFERENCE.md](REFERENCE.md) has every setting.

[KNOWLEDGE.md](KNOWLEDGE.md) is the author's log: it names his addresses, Wi-Fi networks and files, and is the record of
how everything was found out. Read this page first; use KNOWLEDGE for the why.

**The setup guide does these steps with you.** Once the setup page is on (step 1), it opens by itself on a fresh
install (the one-line config, or no remote seen yet), and stays in the menu as "Setup guide". Ten steps: what you need,
the connections (Home Assistant first, each with a test), the room, the brain and pairing, our screens, firmware,
the remote's Wi-Fi, a starter Home from what is connected, the docked screen, and a summary. Each shows a live check
(done / not yet, and why) and the remote's own screens as they will look. It asks before it saves anything; where you
are is kept in `data/brain/wizard.json`. The steps below are the same, by hand.

1. **Install and start.** Node 22+, `npm install`, start `data/config.yaml` with just
   `room: { name: Lounge }` (a config of that one line is valid; `config.example.yaml` is a made-up house with every field
   documented: read it, do not copy it whole). Then add your Home Assistant
   entities on the setup page (Config or the Designer). Put the credentials in the environment ([REFERENCE.md](REFERENCE.md#running-it); with Docker:
   `deploy/neeo.env.example`). Set `NEEO_ADMIN_TOKEN` (16+ characters) so the setup page is on. `npm start`, then open
   `http://<server>:3210/admin/`.
2. **Tell the server where the brain is.** Config `brain.ip` = the hardware brain's address (not this server's). Without it
   (and not standalone) the server answers 503 and says so on Status and in the log. Check the Status page: "Hardware brain". The server reads `brain.ip` at start: after changing it
   (by hand, in Config, or with "Save as brain.ip" on the Pair page) restart the server.
3. **Pair.** Setup page > Pair a remote: send the brain this server's address, make the remote pair again (stop other
   servers or unplug the brain; CHANGE BRAIN; press the brain's top button about a second; PAIR; send the address again
   after every brain restart). Wait for "Remote seen".
4. **Show our screens.** Status > Mode > "Our screens". The server keeps the brain's interface in `data/brain/last-brain-*.xml`
   the first time it runs this way.
5. **Standalone (optional).** Only after step 4: Status > Mode > Standalone. The server then needs no brain; pair again needs it.
6. **Firmware (optional).** [GETTING-STARTED.md](GETTING-STARTED.md#5-firmware-optional), the README's "Firmware patches", and `tools/fw/README.md`. Without it the remote works, with the stock
   fonts and without the options that need firmware.
7. **Option words.** The newer screens (scene row, Night on POWER, doorbell replies, ...) are switched on by words in
   `data/brain/ui-options`. With no such file and firmware v2 or later, a default set is used (restart once the
   firmware is known). [REFERENCE.md](REFERENCE.md#option-words).
   A new firmware build in `data/brain/fw-patch` waits for **Install vN** on Status before it installs itself.
8. **Wi-Fi move, live camera, Home Assistant device:** each is off until its settings are there; Status lists what is off and why.
9. **Design it.** Setup page > Designer.
