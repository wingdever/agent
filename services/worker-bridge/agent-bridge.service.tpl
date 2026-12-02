[Unit]
Description=CodeBuddy worker bridge
After=network.target
StartLimitIntervalSec=60
StartLimitBurst=3

[Service]
Type=notify
NotifyAccess=all
TimeoutStartSec=25s
WorkingDirectory=@REPO_ROOT@
Environment=PATH=@NODE_DIR@:@USER_PATH@
ExecStart=@NODE_BIN@ @REPO_ROOT@/services/worker-bridge/cli.js --worker codebuddy
Restart=on-failure
