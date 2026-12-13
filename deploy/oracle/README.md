# Deploy Papertrail on Oracle Cloud (Always Free)

Papertrail needs one long-running server with a persistent disk: SQLite, the
uploaded files and the background ingest queue all live on that machine. That
rules out serverless hosts like Vercel. An Oracle "Always Free" VM fits and
costs nothing. You end up with `https://<ip-with-dashes>.sslip.io`, a real HTTPS
URL that needs no domain purchase.

Time: about 20 minutes, most of it waiting for installs.

## 1. Create the VM

Console → ☰ menu → **Compute → Instances → Create instance**.

| Setting | Choose |
|---|---|
| Name | `papertrail` |
| Image | **Change image → Ubuntu → Canonical Ubuntu 24.04** (not "Minimal") |
| Shape | **Change shape → Ampere → VM.Standard.A1.Flex**, 1 OCPU, 6 GB memory. If it says *out of capacity*, try another availability domain, or use **Specialty and previous generation → VM.Standard.E2.1.Micro** (also Always Free) |
| Networking | Create new virtual cloud network + **public subnet**; **Assign a public IPv4 address: Yes** |
| SSH keys | **Generate a key pair for me → Save private key** (keep this file) |
| Boot volume | Leave the default |

Click **Create** and wait until the state is **Running**. Copy the **Public IP
address** from the instance page.

Make sure the shape and image show the **Always Free-eligible** label before you click Create.

## 2. Open ports 80 and 443 in Oracle's network

On the instance page: **Primary VNIC → Subnet** link → **Security** (or
**Security Lists**) → **Default Security List** → **Add Ingress Rules**. Add two rules:

| Source CIDR | IP protocol | Destination port |
|---|---|---|
| `0.0.0.0/0` | TCP | `80` |
| `0.0.0.0/0` | TCP | `443` |

Port 80 is needed for the HTTPS certificate challenge, and Caddy redirects it to 443.

## 3. Connect with SSH

On macOS/Linux (Windows: same commands in PowerShell):

```bash
chmod 400 ~/Downloads/ssh-key-*.key
```
```bash
ssh -i ~/Downloads/ssh-key-*.key ubuntu@YOUR_PUBLIC_IP
```

## 4. Run the setup script on the VM

```bash
curl -fsSL https://raw.githubusercontent.com/priyanshsen19/Papertrail/main/deploy/oracle/setup.sh -o setup.sh
```
```bash
bash setup.sh
```

It asks once for your Groq and Gemini API keys, with hidden input (Enter skips one). They are written to
`~/papertrail/.env` (mode 600) on the VM and nowhere else, and `PUBLIC_URL` is set to the HTTPS address. When it finishes, it
prints your URL, e.g. `https://129-146-12-34.sslip.io`. The first visit can take
a minute while Caddy obtains the certificate.

To use your own domain instead, point an A record at the VM's IP and run
`DOMAIN=docs.example.com bash setup.sh`.

## Day to day

| Task | Command (on the VM) |
|---|---|
| Logs | `journalctl -u papertrail -f` |
| Restart | `sudo systemctl restart papertrail` |
| Deploy the latest `main` | `bash ~/papertrail/deploy/oracle/setup.sh` |
| Change the key | edit `~/papertrail/.env`, then restart |
| HTTPS / proxy logs | `journalctl -u caddy -n 50 --no-pager` |

Data lives in `/var/lib/papertrail` and survives restarts and redeploys.

## If something doesn't work

- **The URL times out:** a port is still closed. Recheck the step 2 ingress
  rules. The script opens the VM's own firewall itself.
- **Certificate errors in `journalctl -u caddy`:** port 80 isn't reachable from
  the internet (step 2), or you used `DOMAIN=` and DNS doesn't point at the VM yet.
- **502 from Caddy:** the app isn't running. Check `journalctl -u papertrail -n 100`.
- **"The answer service rejected the server's API key":** fix `GEMINI_API_KEY` in
  `~/papertrail/.env`, then `sudo systemctl restart papertrail`.
