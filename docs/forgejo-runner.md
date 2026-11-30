# Forgejo runner on Unraid (builds the Racky image on every push)

With a runner, every push to `main` runs the tests and publishes
`git.sgiu.net/underwood02/racky:latest` to Forgejo's container registry. Unraid then
shows "update ready" for Racky on the Docker tab like any other container.

You only need this once, and it works for all your repos.

## 1. Repo secret

Forgejo > your avatar > Settings > Applications > Generate new token:
name `racky-registry`, permission **package: Read and write**. Copy it.

Racky repo > Settings > Actions > Secrets > Add secret: name `REGISTRY_TOKEN`, value = the token.

## 2. Create the runner in Forgejo

Your avatar > Settings > Actions > Runners > **Create new runner** (a user runner serves all your repos;
the repo's own Settings > Actions > Runners works too). Name it `unraid`.
Forgejo shows the runner's **UUID** and **token**. Keep the page open.

Newer Forgejo (v15+) no longer hands out registration tokens, so `forgejo-runner register`
fails with "runner registration token not found". The UUID and token go straight into the
runner's config file instead, which needs Forgejo Runner v12 or newer (this uses 13).
If Actions isn't listed, enable it under the repo's Settings > Units.

## 3. Runner container (Unraid terminal)

Put your UUID and token in the first two lines:

```bash
UUID=PASTE_UUID
TOKEN=PASTE_TOKEN
docker rm -f forgejo-runner 2>/dev/null
mkdir -p /mnt/user/appdata/forgejo-runner && cd /mnt/user/appdata/forgejo-runner
rm -f .runner config.yml
cat > config.yml <<EOF
log:
  level: info
runner:
  capacity: 1
  timeout: 3h
  labels: ["docker:docker://node:22-bookworm"]
container:
  docker_host: automount
  valid_volumes: ["/var/run/docker.sock"]
server:
  connections:
    forgejo:
      url: https://git.sgiu.net/
      uuid: $UUID
      token: $TOKEN
EOF
chmod 600 config.yml
docker run -d --name forgejo-runner --restart unless-stopped --user 0:0 \
  -v "$PWD:/data" -w /data -v /var/run/docker.sock:/var/run/docker.sock \
  code.forgejo.org/forgejo/runner:13 forgejo-runner daemon --config config.yml
sleep 10; docker logs --tail 20 forgejo-runner
```

The runner should show as idle under Settings > Actions > Runners. Queued runs start by themselves;
otherwise open the run in the **Actions** tab and re-run it. When the `image` job is green the package
appears under your Forgejo profile > Packages.

If the `image` job fails at docker login with "password is empty", the `REGISTRY_TOKEN` secret is missing
(step 1).

Security note: a runner with the Docker socket can control the Unraid Docker host. Only let it
run jobs for your own repos.

## 4. Switch Racky to the published image

```bash
curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | SOURCE=registry bash
```

From then on manage Racky from the Docker tab: Edit, Force update, logs, WebUI.
