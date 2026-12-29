# Settings of gunicorn for DodgeNet. gunicorn reads this file by itself when it is started in this folder, so the start
# command of a host stays the plain one:
#     gunicorn app:app --bind 0.0.0.0:$PORT
# (options given on the command line win over this file).
import os

# ONE process. The limit of waiting requests per person (MAX_POLLS_PER_USER) and the other counters are kept in the memory
# of a process, and the database is one SQLite file. Many requests at the same time are served by the threads of that
# process.
workers = 1

# Every browser keeps one request open for up to 25 seconds ("long polling", /api/events). With the default worker, which
# serves one request at a time, a single such request makes EVERY other request wait until it ends: the messenger is then
# unusable for two people at once. A waiting request holds a thread, so there have to be many of them.
worker_class = "gthread"
threads = int(os.getenv("GUNICORN_THREADS", "64"))

timeout = 120
graceful_timeout = 30
keepalive = 5

# Load the app once, in the master process: prepare_server() (the tables and the clean-up at start) then runs once.
preload_app = True

# Used only when no --bind is given (Render gives the port in $PORT)
bind = f"0.0.0.0:{os.getenv('PORT', '8000')}"

accesslog = "-"
