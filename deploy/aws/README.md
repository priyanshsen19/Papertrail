# Deploy Papertrail on AWS EC2

Papertrail needs one long-running server with a persistent disk (SQLite, the
uploaded files and the background ingest queue all live on it), so an EC2 VM
fits and serverless hosts don't. The same setup script as the Oracle guide
([../oracle/setup.sh](../oracle/setup.sh)) does everything on the VM; you end up
with `https://<ip-with-dashes>.sslip.io`, a real HTTPS URL with no domain to buy.

Time: about 20 minutes, most of it waiting for installs.

**Cost:** check the AWS Free Tier terms on your account before you start; they
have changed over time. A small instance, its disk and its public IPv4 address
are all billed outside whatever free allowance or credits you have. Set a
budget alert (Billing → Budgets) so a surprise shows up as an email, not a bill.

## 1. Launch the instance

Console → pick region **Asia Pacific (Mumbai) ap-south-1** (top right) →
**EC2 → Instances → Launch instances**.

| Setting | Choose |
|---|---|
| Name | `papertrail` |
| AMI | **Ubuntu Server 24.04 LTS** (64-bit x86; or Arm if you pick a `t4g` type) |
| Instance type | The one marked **Free tier eligible** (e.g. `t3.micro` or `t2.micro`, 1 GB memory: the script adds swap so the build fits). `t3.small` (2 GB) builds faster if you're paying anyway |
| Key pair | **Create new key pair** → RSA, `.pem` → it downloads; keep it |
| Network settings → Edit | **Auto-assign public IP: Enable**. Security group: create one with **SSH (22) from My IP**, **HTTP (80) from Anywhere**, **HTTPS (443) from Anywhere** |
| Storage | 20 GB gp3 (the default 8 GB is tight for Node, the build and uploads) |

Click **Launch instance**, open it, wait for **Running**, and copy the
**Public IPv4 address**.

Port 80 is needed for the HTTPS certificate challenge; Caddy redirects it to 443.

**Keep the address stable:** an EC2 public IP changes if you *stop* and *start*
the instance (a reboot keeps it). The URL is built from the IP, so a new IP
means a new URL. To keep one, allocate an **Elastic IP** (EC2 → Elastic IPs →
Allocate → Associate with the instance) *before* running the script.

## 2. Connect with SSH

```bash
chmod 400 ~/Downloads/papertrail.pem
```
```bash
ssh -i ~/Downloads/papertrail.pem ubuntu@YOUR_PUBLIC_IP
```

(Or use **Connect → EC2 Instance Connect** in the console for a browser terminal.)

## 3. Run the setup script on the VM

```bash
curl -fsSL https://raw.githubusercontent.com/priyanshsen19/Papertrail/main/deploy/oracle/setup.sh -o setup.sh
```
```bash
bash setup.sh
```

It asks once for your **Groq** and **Gemini** API keys (hidden input; Enter
skips one). They are written to `~/papertrail/.env` (mode 600) on the VM and
nowhere else. It sets `PUBLIC_URL` to the HTTPS address, so reset links and
Google sign-in point at it. When it finishes it prints the URL, e.g.
`https://13-233-10-20.sslip.io`. The first visit can take a minute while Caddy
obtains the certificate.

Own domain instead: point an A record at the IP and run `DOMAIN=docs.example.com bash setup.sh`.

## 4. Optional: Google sign-in and reset emails

Add `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and the `SMTP_*` settings to
`~/papertrail/.env`, then `sudo systemctl restart papertrail`. In Google Cloud,
add `https://<your-sslip-domain>` as an authorized JavaScript origin and
`https://<your-sslip-domain>/api/auth/google/callback` as a redirect URI (main
README: Sign-in options).

## Moving your existing accounts and documents (optional)

The VM starts empty. To bring over what's on your laptop, stop the app on both
machines, then from the Papertrail folder on your laptop copy the data folder
(the database and uploaded files; file paths inside the database are relative, so they still match):

```bash
rsync -av -e "ssh -i ~/Downloads/papertrail.pem" ./data/ ubuntu@YOUR_PUBLIC_IP:/var/lib/papertrail/
```

Then `sudo systemctl restart papertrail` on the VM.

## Day to day

| Task | Command (on the VM) |
|---|---|
| Logs | `journalctl -u papertrail -f` |
| Restart | `sudo systemctl restart papertrail` |
| Deploy the latest `main` | `bash ~/papertrail/deploy/oracle/setup.sh` |
| Change a key | edit `~/papertrail/.env`, then restart |
| HTTPS / proxy logs | `journalctl -u caddy -n 50 --no-pager` |

Data lives in `/var/lib/papertrail` and survives restarts and redeploys (not
instance termination: terminating deletes the disk).

## If something doesn't work

- **The URL times out:** the security group is missing port 80 or 443 from `0.0.0.0/0`.
- **SSH times out:** port 22 is limited to "My IP" and your IP changed; edit the rule.
- **Certificate errors in `journalctl -u caddy`:** port 80 isn't reachable, or the IP changed after setup (re-run the script).
- **502 from Caddy:** the app isn't running: `journalctl -u papertrail -n 100 --no-pager`.
- **The build is killed / runs out of memory:** check `swapon --show` lists `/swapfile`; re-run the script.
