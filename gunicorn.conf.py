# gunicorn loads ./gunicorn.conf.py automatically, so this applies on Render too.
# AI image requests (~10-20 s) and the critics (up to a minute) are slow but just
# waiting on OpenAI, so the single free-tier worker runs plenty of threads: a few
# people drawing at once must not keep everyone else from loading a page.
timeout = 180
workers = 1
threads = 16
