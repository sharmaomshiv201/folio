"""Keep a copy of Project Gutenberg's catalogue, for the free classics search.

Runs in the background on each start (see render.yaml); only downloads when
the copy is over a week old. `--force` downloads it now.
"""
from django.core.management.base import BaseCommand

from library import classics


class Command(BaseCommand):
    help = "Download Project Gutenberg's catalogue (weekly) for the free classics search."

    def add_arguments(self, parser):
        parser.add_argument("--force", action="store_true", help="Download even if the copy is recent.")

    def handle(self, *args, force=False, **opts):
        try:
            n = classics.load_catalogue(force=force)
        except Exception as exc:  # noqa: BLE001 - never take the site down over this
            self.stderr.write(f"Couldn't load Gutenberg's catalogue: {exc}")
            return
        self.stdout.write(f"Loaded {n} books." if n else "Catalogue is up to date.")
