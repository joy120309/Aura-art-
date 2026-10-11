# gunicorn loads ./gunicorn.conf.py automatically, so this applies on Render too.
# AI Draw (image edits) and the critics can run well past gunicorn's default 30s
# worker timeout, which would kill the request mid-flight; threads let a slow AI
# request not block everyone else on the single free-tier worker.
timeout = 180
workers = 1
threads = 4
