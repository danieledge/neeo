# Getting started

This takes you from a NEEO brain and TR2 remote on your shelf to the remote showing your own Home Assistant screens. Plan on half an hour, plus time to build firmware if you want it.

The setup page has a setup guide that walks you through most of this, with a live check at each step. This page is the same path written out, with the reasons and what to do when a step does not work.

## Do I need to jailbreak the brain?

No. People often ask this because other NEEO projects patch the brain. This one does not.

The server needs one thing from the brain: to accept a single HTTP call, `overrideBrainHost`, which tells it to hand the remote a different server address the next time the remote pairs. The stock brain firmware answers that call. Nothing on the brain is changed, and this project never writes to it.

Rooting the brain is optional and only useful if you want to look around inside it. [DustBuilder](https://builder.dontvacuum.me/neeo.html) builds a patched brain image with SSH enabled. Its own page warns that a brain can be bricked, and its privacy text says submitted email addresses may be sold, so use a throwaway address. I rooted mine to read its files. You do not need to.

## 1. What you need

- **A NEEO brain that still works** and a TR2 remote that was paired with it at least once. The brain is needed for pairing (it is the only thing with the remote's radio) and as the source of the stock firmware files. Tested with the last NEEO release (remote firmware 0.53.8). Do not factory-reset the brain: setting it up again needed the NEEO cloud, which is gone. A remote that was reset can be paired again through the brain.
- **A machine to run the server**, always on, on the same LAN as the brain and the remote's Wi-Fi. Either Docker (with Compose) or Node 22 or later. Give it a fixed address (a DHCP reservation): the remote stores the address when it pairs and keeps using it.
- **Ports** on that machine, open to the LAN: TCP 3000 and UDP 3201 (the remote talks to these), and TCP 3210 (the setup page).
- **Home Assistant**, its address (use the IP, not a `.local` name) and a long-lived access token (your HA profile > Security).
- **Optional:**
  - Music Assistant, for music on your speakers (`MA_URL`, `MA_TOKEN`).
  - An Apple TV in Home Assistant, for the TV screen.
  - UniFi Protect, for a live camera picture (needs patched firmware v15 or later).
  - An MQTT broker, so the remote shows up as a device in Home Assistant and its buttons can fire automations.

The brain's address is in your router's list of devices.

## 2. Start the server

Get the code:

```bash
git clone https://github.com/danieledge/neeo.git
cd neeo
```

Make up an admin token for the setup page (16 characters or more):

```bash
openssl rand -hex 24
```

### With Docker

```bash
mkdir -p data && chown 1000:1000 data
cp deploy/neeo.env.example neeo.env && chmod 600 neeo.env
```

Edit `neeo.env` and set at least:

```
HA_URL=http://192.0.2.10:8123
HA_TOKEN=<your long-lived token>
NEEO_ADMIN_TOKEN=<the token you made>
NEEO_BRAIN_IP=<brain>
NEEO_PUBLIC_HOST=<server>
```

`<brain>` is the brain's IP address and `<server>` is this machine's IP address as the remote sees it. Then:

```bash
docker compose -f deploy/compose.yml up -d --build
```

The container uses host networking, restarts by itself, and has `ffmpeg` and the fonts built in.

### With Node

```bash
npm install
mkdir -p ~/.local/share/fonts/neeo && cp deploy/fonts/*.ttf ~/.local/share/fonts/neeo/ && fc-cache -f
```

Put the same variables as above in the environment (not in a file in the repo), then:

```bash
npm start
```

Install `ffmpeg` too if you want the live camera picture later. If something like systemd restarts the server when it exits, also set `NEEO_SUPERVISED=1`, so the setup page can restart it to apply a saved config.

### Open the setup page

Go to `http://<server>:3210/admin/` and log in with the admin token. On a fresh install the setup guide opens by itself (it is also in the menu as "Setup guide"). Without `NEEO_ADMIN_TOKEN` the page stays off and says so.

With no `data/config.yaml` the server writes a one-room config and starts with it. That is fine. You fill in the rest on the setup page (Config, or the Designer), or by copying parts of `config.example.yaml`, which documents every field.

Check Status: Home Assistant should be connected, and "Hardware brain" should show the brain's address. The server reads `brain.ip` / `NEEO_BRAIN_IP` only at start, so restart it after changing it.

## 3. Point the remote at the server

This is the "taking over" step. The remote learns its brain's address only when it pairs over the radio. So you tell the brain to give out this server's address instead of its own, and then make the remote pair once more.

**Tell the brain.** Use the button on the setup page (Pair a remote, or the guide's pairing step), or send it yourself:

```bash
curl http://<brain>:3000/projects/home/tr2/overrideBrainHost/<server>
```

The brain answers `WITH_GREAT_POWER_COMES_GREAT_RESPONSIBILITY` when it took it. For about 45 seconds after the brain starts it answers 502: wait and send it again.

The brain keeps this in memory only. It forgets it every time it restarts, so send it again after any brain restart, and always just before you pair.

**Make the remote pair again.**

1. Make the remote lose its current server: unplug the brain for a moment (and stop any other server that answers this remote). Press a tile on the remote until it shows "Something went wrong" / "can't communicate with brain".
2. Plug the brain back in and wait about a minute, until it answers again.
3. Send the `overrideBrainHost` call again (the restart cleared it).
4. On the remote, choose **CHANGE BRAIN**.
5. Press the top of the brain for about a second (its light blinks), then tap **PAIR** on the remote, held close to the brain.
6. Watch the Pair page or the guide: it says when the remote asks this server for its screens.

The remote gets the Wi-Fi network and password from the brain during pairing, so it joins the same network the brain uses.

After this the remote keeps the server's address. You only pair again after a remote reset, a changed Wi-Fi password, or to move the remote to a different server.

**To undo it** and go back to the plain brain: send the brain its own address (`curl http://<brain>:3000/projects/home/tr2/overrideBrainHost/<brain>`), or just restart the brain, then pair the remote again as above. It then talks to the brain directly.

## 4. Show our screens

Right after pairing the server is in **Relay** mode: the remote shows the brain's own screens, passed through the server. On Status > Mode choose **Our screens**. The first time it runs this way the server saves the brain's interface files (`data/brain/last-brain-gui.xml` and `last-brain-guidata.xml`).

The screens fill in as you add things to the config: rooms, lights, players, the Apple TV, cameras, the doorbell, heating. The Designer on the setup page edits Home, the scene row, the keys, the POWER-hold menu and the rest, with a preview drawn the way the remote draws it. The viewer (`/admin/viewer/`) shows the live remote screens in your browser, with dry-run buttons.

| Mode | The remote gets | Needs |
|---|---|---|
| Relay | the brain's own screens, through this server | `brain.ip` |
| Our screens | our screens, still with the brain on | `brain.ip` |
| Standalone | our screens, no brain at all | the brain's interface saved first (run once in Our screens) |

**Standalone** is optional. Once the brain's interface is saved, Status > Mode > Standalone lets you unplug the brain. You need it back to pair again and to fetch its stock firmware files. With patched firmware v7 or later, the **Brain radio** switch on Status should be off without the brain (it is off by default in standalone).

## 5. Firmware (optional)

The remote works on its stock firmware. Patched builds add new fonts and icons, speed, the live camera picture, the docked clock screen and Wi-Fi moves. The README's firmware table lists what each build adds. No firmware is in this repo: you build every image from the stock files your own brain serves.

**Build it.** Follow [tools/fw/README.md](../tools/fw/README.md): fetch the stock files from your brain into `data/firmware/stock/`, then run the build chain from `build_v2.py` up to the build you want, each with its verify script. Each build checks the one before it byte for byte.

**Offer it.** Name the build in a file:

```bash
echo v20 > data/brain/fw-patch
```

**The first patched build goes on by hand**, through the remote's bootloader menu:

1. With the build named in `fw-patch`, restart the remote on its dock so it downloads the files. The Log page shows the firmware requests.
2. Hold POWER for 15 seconds, until the remote turns off.
3. Press POWER and MUTE together. The bootloader menu appears.
4. Press **OK**. The remote installs the build and restarts by itself in about a minute.

**Never press MENU in the bootloader menu.** MENU starts recovery mode, which factory-resets the remote, and it then has to pair again through the brain.

**From v10 on, later builds install over Wi-Fi.** Name the new build in `fw-patch`, then press **Install vN** on the setup page's Status. Leave the remote on its stand for a few minutes, or turn it off and on (hold POWER, Turn off the remote, then press POWER) within 30 minutes of pressing Install. It shows "Preparing firmware upgrade", restarts, and Status then says "Running: vN". The switch "Install firmware by itself" on Status lets new builds install on the stand without asking.

**To go back to stock**, put `stock` in `fw-patch` and install it the same way. The bootloader and recovery images are never changed, so the bootloader menu always works.

## 6. Option words

Some screens are switched on by words in `data/brain/ui-options`: the scene row, Night on POWER held, the doorbell's quick replies and others. They need patched firmware v2 or later (the `native` word).

If you have no `ui-options` file and the remote runs v2 or later, the server uses a default set, so you usually do not need to touch this. Restart the server once after the first patched build, so it knows the firmware. A file of your own, even an empty one, replaces the defaults. The full list is in [REFERENCE.md](REFERENCE.md#option-words).

## 7. The extras

Each of these is off until its settings are there, and Status says what is missing:

- **Music Assistant:** `MA_URL`, `MA_TOKEN`.
- **The remote in Home Assistant (MQTT):** `MQTT_HOST` (plus login if your broker has one). Events from the remote then appear as device triggers in Home Assistant's automation editor.
- **Live camera picture:** firmware v15+, `UNIFI_PROTECT_*` including the certificate fingerprint, `remote.address` (the remote's fixed IP) and `ffmpeg`.
- **Move the remote to another Wi-Fi network:** firmware v17+, `remote.wifi` in the config, then Status > Remote Wi-Fi.
- **Docked screen** (a bedside clock with weather, music or a camera): firmware v18+, `remote.dock_screen`.

Every variable is listed in [REFERENCE.md](REFERENCE.md).

## Troubleshooting

**The remote shows "Something went wrong" or "can't communicate with brain".** It cannot reach the server it was paired with. Check the server is running, that `<server>` is the address it was paired with, and that TCP 3000 and UDP 3201 are open. The Log page shows every request from the remote.

**The server log says 503.** The server has no usable brain address: `brain.ip` / `NEEO_BRAIN_IP` is missing, or set to the server's own address. Set it to the brain and restart. In standalone mode this does not apply.

**404 in standalone mode.** The brain's interface was never saved. Switch standalone off, run once in Our screens with the brain on, then switch it back on.

**The remote still goes to the old brain after pairing.** The brain forgot the override (it restarted). Send `overrideBrainHost` again and pair again.

**`overrideBrainHost` answers 502.** The brain has just started. Wait about 45 seconds.

**The remote flipped back to the brain's screens on its own.** If the remote restarts twice within two minutes on our screens, the server's crash guard switches to Relay (the log says CRASH GUARD) and tries our screens again a few minutes later. A firmware install does not count. You can also set Mode back to Our screens yourself.

**A firmware install does nothing.** Look at Status. "Waiting" means put the remote on its stand and leave it, or turn it off and on. "Failed" gives the reason: press Install again and turn the remote off and on. If it fails twice, use the bootloader menu (OK, never MENU).

**I want the stock setup back.** Install `stock` firmware if you put a patched build on. Then undo the override (send the brain its own address, or restart it) and pair the remote with the brain again. The brain itself was never changed, so it carries on as before.

More detail: [REFERENCE.md](REFERENCE.md) for every setting, [KNOWLEDGE.md](KNOWLEDGE.md) for how all of it was found out.
