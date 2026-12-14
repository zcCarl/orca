#!/usr/bin/env bash
set -eu
export ORCA_BACKGROUND_LAUNCH=1
root="$(cd "$(dirname "$0")/../../.." && pwd)"
: "${PRIVATE_TEST_TOOLS:?Provide a directory containing node-v24.22.3-linux-x64/bin/node}"
: "${PLAYWRIGHT_BROWSERS_PATH:?Provide a directory with Playwright Chromium headless shell}"
test -f "$root/cloud/dist/linux-test-07/orca-server-linux-x64.tar.gz"
test -f "$PRIVATE_TEST_TOOLS/node.tgz"
test -x "$PRIVATE_TEST_TOOLS/node-v24.22.3-linux-x64/bin/node"
mode=''
transport=''
template=''
for arg in "$@"; do
  case "$arg" in
    --activate) mode=$arg ;;
    --sftp) transport=$arg ;;
    --template) test -f "$root/cloud/dist/template-test-08/template-x64.tgz"; template=$arg ;;
    *) echo 'Expected [--activate] [--sftp] [--template]' >&2; exit 2 ;;
  esac
done
docker run --rm --network none --security-opt no-new-privileges --tmpfs /run/orca-test:mode=755 -e "VERIFY_MODE=$mode" -e "TRANSFER_MODE=$transport" -e "TEMPLATE_MODE=$template" \
  --init -e ORCA_BACKGROUND_LAUNCH=1 -i -v "$root:/work/verify:ro" \
  -v "$PRIVATE_TEST_TOOLS:/work/tools:ro" -v "$PLAYWRIGHT_BROWSERS_PATH:/work/browser:ro" \
  -w /work/verify orca-accept-06-ssh:local /bin/bash -es <<'ENDSSH'
set -eu
umask 077
test "$(id -u ubuntu)" = 1000
mkdir -p /run/sshd
chmod 700 /home/ubuntu
touch /run/orca-test/isolated
chmod 644 /run/orca-test/isolated
cd /run/orca-test
ssh-keygen -q -t ed25519 -N '' -f host
ssh-keygen -q -t ed25519 -N '' -f client
chown ubuntu:ubuntu client
cp client.pub /home/ubuntu/authorized_keys
chown ubuntu:ubuntu /home/ubuntu/authorized_keys
printf '[127.0.0.1]:22446 ' >known_hosts
cat host.pub >>known_hosts
chmod 644 known_hosts
cat >config <<'CONFIG'
Port 22446
ListenAddress 127.0.0.1
HostKey /run/orca-test/host
PidFile /run/orca-test/server.pid
AuthorizedKeysFile /home/ubuntu/authorized_keys
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
AuthenticationMethods publickey
UsePAM yes
AllowUsers ubuntu
DisableForwarding yes
PermitTTY no
SetEnv ORCA_BACKGROUND_LAUNCH=1
CONFIG
if [[ "$TRANSFER_MODE" == --sftp ]]; then
  echo 'Subsystem sftp internal-sftp' >>config
fi
/usr/sbin/sshd -f /run/orca-test/config -E /run/orca-test/service.log
cd /work/verify
runuser -u ubuntu -- /usr/bin/ssh -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/orca-test/known_hosts -F /dev/null -i /run/orca-test/client -p 22446 ubuntu@127.0.0.1 'uname -m' </dev/null || { tail -6 /run/orca-test/service.log; exit 1; }
export PRIVATE_TEST_CHROME="$(find /work/browser -name chrome-headless-shell -type f | head -1)"
test -x "$PRIVATE_TEST_CHROME"
runuser -u ubuntu -- env ORCA_BACKGROUND_LAUNCH=1 PATH="/work/tools/node-v24.22.3-linux-x64/bin:/usr/bin:/bin" NODE_PATH=/work/verify/node_modules PRIVATE_TEST_CHROME="$PRIVATE_TEST_CHROME" node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON cloud/deploy/client/verify-account.mjs --relay --ssh "$VERIFY_MODE" "$TRANSFER_MODE" "$TEMPLATE_MODE"
ENDSSH
