[program:agent-channel]
command=/bin/bash @REPO_ROOT@/scripts/channel-daemon.sh
user=@USER@
directory=@REPO_ROOT@
autostart=true
autorestart=true
startsecs=5
startretries=10
stopsignal=TERM
stopasgroup=true
killasgroup=true
stdout_logfile=@REPO_ROOT@/data/logs/channel-run.log
stdout_logfile_maxbytes=10MB
stdout_logfile_backups=3
stderr_logfile=@REPO_ROOT@/data/logs/channel-run.err.log
stderr_logfile_maxbytes=10MB
stderr_logfile_backups=3
