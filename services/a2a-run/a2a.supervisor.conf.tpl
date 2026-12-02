[program:agent-a2a]
command=@NODE_BIN@ @REPO_ROOT@/services/a2a-run/cli.js --instance=@A2A_INSTANCE@
user=@USER@
directory=@REPO_ROOT@
autostart=true
autorestart=true
startsecs=5
startretries=10
stopsignal=TERM
stopasgroup=true
killasgroup=true
stdout_logfile=@REPO_ROOT@/data/logs/a2a-run.log
stdout_logfile_maxbytes=10MB
stdout_logfile_backups=3
stderr_logfile=@REPO_ROOT@/data/logs/a2a-run.err.log
stderr_logfile_maxbytes=10MB
stderr_logfile_backups=3
