# Forgejo runner on Unraid (builds the Racky image on every push)

With a runner, every push to `main` runs the tests and publishes
`git.sgiu.net/underwood02/racky:latest` to Forgejo's container registry. Unraid then
shows "update ready" for Racky on the Docker tab like any other container.

You only need this once, and it works for all your repos.

## 1. Repo secret

Forgejo > your avatar > Settings > Applications > Generate new token:
name `racky-registry`, permission **package: Read and write**. Copy it.

Racky repo > Settings > Actions > Secrets > Add secret: name `REGISTRY_TOKEN`, value = the token.

## 2. Runner token

Racky repo (or your user/org, to share it) > Settings > Actions > Runners > **Create new runner**. Copy the token.
If Actions isn't listed, enable it under the repo's Settings > Units (or ask the Forgejo admin: `[actions] ENABLED = true`).

## 3. Runner container (Unraid terminal)

```bash
mkdir -p /mnt/user/appdata/forgejo-runner && cd /mnt/user/appdata/forgejo-runner

# register (once)
docker run --rm -it -v "$PWD:/data" -w /data --user 0:0 code.forgejo.org/forgejo/runner:9 \
  forgejo-runner register --no-interactive \
  --instance https://git.sgiu.net --token PASTE_RUNNER_TOKEN \
  --name unraid --labels docker:docker://node:22-bookworm

# config that gives job containers access to Docker
docker run --rm -v "$PWD:/data" -w /data --user 0:0 code.forgejo.org/forgejo/runner:9 \
  forgejo-runner generate-config > config.yml
sed -i 's|^\(\s*\)docker_host:.*|\1docker_host: "automount"|' config.yml
sed -i 's|^\(\s*\)valid_volumes:.*|\1valid_volumes: ["/var/run/docker.sock"]|' config.yml

# run it
docker run -d --name forgejo-runner --restart unless-stopped --user 0:0 \
  -v "$PWD:/data" -w /data -v /var/run/docker.sock:/var/run/docker.sock \
  code.forgejo.org/forgejo/runner:9 forgejo-runner daemon --config config.yml
```

Check the runner shows as idle under Settings > Actions > Runners, then push any commit.
The **Actions** tab shows the run; when the `image` job is green the package appears under
your Forgejo profile > Packages.

Security note: a runner with the Docker socket can control the Unraid Docker host. Only let it
run jobs for your own repos.

## 4. Switch Racky to the published image

```bash
curl -fsSL https://git.sgiu.net/underwood02/racky/raw/branch/main/unraid/install.sh | SOURCE=registry bash
```

From then on manage Racky from the Docker tab: Edit, Force update, logs, WebUI.
