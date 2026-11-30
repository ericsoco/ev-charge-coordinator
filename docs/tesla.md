# Tesla reference

Detail behind the README's [Vehicle account setup](../README.md#vehicle-account-setup):
how registration, virtual-key pairing, and signed commands actually work, plus
recovery procedures. The README carries the setup steps; this doc explains and
extends them.

## Registration vs. signing in

> **Registration is a separate step from signing in.** Authorizing the app in the
> browser, and setting an Allowed Origin, neither of them registers your application
> with Tesla. Until `POST /api/1/partner_accounts` has been called, Tesla answers
> *every* `/api/1` call with `HTTP 412`, so sign-in appears to succeed and then
> nothing works. `pair-tesla-key` performs it.

Two more setup details worth pinning down:

- The redirect URI must match `http://localhost:8089/callback` **exactly**, or the
  token exchange fails with `invalid_redirect_url`.
- To generate the key pair by hand instead of letting `pair-tesla-key` do it, the
  equivalent of what it produces is:

  ```bash
  openssl ecparam -name prime256v1 -genkey -noout -out private-key.pem
  openssl ec -in private-key.pem -pubout -out public-key.pem
  ```

## Virtual key pairing

Vehicles that use the Vehicle Command Protocol verify a signature on every command,
made with an application key pair that a trusted human must add to the car. Tesla's
docs are explicit that this step cannot be automated away.

`pair-tesla-key` does everything up to that tap, in three steps:

```bash
npm start -- pair-tesla-key --domain your-domain.com
```

1. **Host the public key.** The command generates (or reuses) a P-256 key pair in
   your config directory and prints the exact URL to serve the public key from. The
   private key is written `0600` and is reused on every run — replacing it
   invalidates the pairing on every already-paired vehicle.
2. **Verify the published key.** It fetches the well-known URL and compares what
   comes back against the local key, so a 200 that serves an HTML error page or a
   stale key from another machine is caught before you tap Approve in the Tesla
   app. Registering can be repeated, but a mismatched key makes pairing appear to
   succeed and every later command fail.
3. **Register the domain with Tesla**, then re-read the key back to confirm Tesla
   holds the same one. A mismatch is reported rather than waved through, because it
   pairs successfully and then fails every command.

   This step mints a *partner* token from your Client ID/Secret using the
   `client_credentials` grant, which is separate from signing in. Tesla documents no
   `refresh_token` and no `offline_access` scope for that grant — it is re-minted from
   client credentials rather than refreshed.

Finally it prints the pairing deep link:

```
https://tesla.com/_ak/your-domain.com?vin=<your-vin>
```

Open it on a device signed in to the Tesla app that owns the car, and approve the
key when the app prompts. Re-running the command is safe: it does not regenerate
the key.

### Three separate gates, in this order

Each is checked by Tesla independently, and the second and third are easy to
mistake for the first:

1. **Registration** — `POST /api/1/partner_accounts` enrolls your *key*. This command.
2. **Consent** — you must have authorized the app for your *account*. Tesla's developer
   guide states the pairing flow requires the user to have already granted
   `vehicle_device_data`, `vehicle_cmds` or `vehicle_location`. Signing in
   (`authenticate`) does this; registering does not.
3. **Pairing** — the `_ak/` tap in the app, which only works once 1 and 2 are done.

If you tap the link before consenting, the Tesla app displays an error dialog:

```
Unable to Grant Third-Party Access
Adding a virtual key for "<domain>" is forbidden because you have not granted
"<domain>" access to your account
```

`pair-tesla-key` checks gate 2 before printing the link, and `--check-only` reports the
state of all three at once.

### Options

| Option | Effect |
| --- | --- |
| `--domain <domain>` | Domain to use (defaults to the stored one) |
| `--vin <vin>` | Vehicle to pair (defaults to the stored VIN) |
| `--check-only` | Report key/registration state; change nothing |
| `--skip-registration` | Verify the hosted key and print the link, without calling Tesla |
| `--rotate-key` | Generate a fresh key pair (every already-paired vehicle must re-approve) |

### Pairing cannot be verified from the command line

Tesla documents no endpoint that reports whether a given VIN holds an application
key — the only documented signal is `key_paired` in a fleet-telemetry response,
which requires a signed request and a configured telemetry server. To confirm
afterwards, run a command; a vehicle that rejects the key answers
`your public key has not been paired with the vehicle`.

## Recreated your Tesla application?

Deleting and recreating the app on developer.tesla.com invalidates the client
ID/secret but **not** your application key pair (`private-key.pem` never left
this machine). To get back to a working state:

1. `node dist/index.js authenticate --reauth` — the CLI detects the dead client
   ID at the token endpoint and prompts for the new ID/secret (or pass
   `--client-id` / `--client-secret`).
2. On developer.tesla.com, set the new app's **Allowed Origins** to include
   `https://<your-domain>` — domain registration fails with HTTP 422 without it.
3. `node dist/index.js pair-tesla-key --domain <your-domain>` — re-registers the
   domain under the new app and prints the pairing link.
   - **`Public key hash has already been taken`?** The recreated app cannot claim
     the old key (confirmed live 2026-10-24): re-run with `--rotate-key`, upload
     the printed public key to the hosting path, re-run **without** the flag,
     then re-approve on every vehicle.
4. Open the printed `https://tesla.com/_ak/<domain>` link and approve in the
   Tesla app; confirm with `pair-tesla-key --check-only`.

Rotation is required exactly when Tesla reports the hash conflict above — the
common case after recreating an app — and is otherwise unnecessary (the private
key never left this machine). Whenever it runs, `--rotate-key` re-uploads the
new public key to the hosting path and re-pairs every vehicle, and the flag must
be dropped from the re-run so the key is not rotated twice.

## Vehicle Command Proxy: operation

The README covers what the [`tesla-http-proxy`](https://github.com/teslamotors/vehicle-command)
sidecar is and how to install it. Operational detail:

- Set `ECC_TESLA_PROXY_BIN` if the binary is not at `~/go/bin/tesla-http-proxy`.
- `start` launches the proxy (status line: `✓ Tesla command proxy: pid …, port 4443`),
  and `exit` stops it. A one-shot `charge-from-battery` starts it on demand.
- TLS material is generated once into the config directory (`tesla-proxy/`,
  owner-only) — the proxy refuses to run without TLS, and its TLS key must differ
  from the command key.
- The command key is your existing `private-key.pem` from `pair-tesla-key`. That
  pairing tap is what enrolls the key **in the vehicle**; without it, a command
  fails with `your public key has not been paired with the vehicle`. Re-running
  `pair-tesla-key` only re-prints the link — the tap is the enrollment. If the
  app says the key already exists, remove it from the vehicle's key list first,
  then re-tap the link. (Verified end-to-end 2026-10-16: an idempotent
  `set_charge_limit` was signed by the proxy and accepted by the physical
  vehicle.)

