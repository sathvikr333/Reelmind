"""Protecting ourselves from outside services that fail or crawl (TMDB,
Wikidata, the picture bucket, email, Redis).

A visitor's request runs on one of a few threads: a service that is down must
be left alone, and one that is slow must be cut off."""

import logging
import threading
import time
import zlib

import httpx

log = logging.getLogger("reelmind.breaker")


class Breaker:
    """Opens after `threshold` failures in a row. After `cooldown` it is
    "half open": one trial call may go, and its result closes it or opens it
    again.

    `is_open` only looks. `allow()` is for the moment just before the call:
    it is what hands out the single trial."""

    def __init__(self, threshold: int = 3, cooldown: float = 60, clock=time.monotonic, name: str = "TMDB") -> None:
        self.threshold, self.cooldown, self._clock = threshold, cooldown, clock
        self.name = name  # for the log
        self._lock = threading.Lock()
        self.reset()

    @property
    def is_open(self) -> bool:
        now = self._clock()
        return now < self._open_until or (self._tripped and now < self._trial_until)

    def allow(self) -> bool:
        with self._lock:
            if self.is_open:
                return False
            if self._tripped:
                # A lease, not a flag: a trial that never reports must not
                # keep everyone out for ever.
                self._trial_until = self._clock() + self.cooldown
            return True

    def success(self) -> None:
        with self._lock:
            self._failures, self._tripped, self._trial_until = 0, False, 0.0

    def failure(self) -> bool:
        """True if this failure opened it."""
        with self._lock:
            self._failures += 1
            now = self._clock()
            # Still not proven well since the last time: one failure is enough.
            if self._failures < self.threshold and not (self._tripped and now >= self._open_until):
                return False
            self._open_until = now + self.cooldown
            self._failures, self._tripped, self._trial_until = 0, True, 0.0
        log.warning("%s keeps failing: not asking it for %ss", self.name, self.cooldown)
        return True

    def reset(self) -> None:
        self._failures, self._tripped = 0, False
        self._open_until, self._trial_until = 0.0, 0.0


class AnswerTooBig(httpx.DecodingError, ValueError):
    pass


def read_body(response: httpx.Response, deadline: float, max_bytes: int) -> bytes:
    """The body of a streamed response, given up on when it is too big or not
    complete by `deadline` (time.monotonic).

    httpx's timeout is per read, so an answer trickling in could take for
    ever. iter_raw() without a size hands over each piece as it arrives (with
    a size it waits until that much has collected), and we unpack it here so
    a small compressed answer can't turn into a huge one in memory."""
    if response.is_stream_consumed:  # already in memory (a test transport)
        pieces, encoding = [response.content], "identity"
    else:
        pieces = response.iter_raw()
        encoding = response.headers.get("content-encoding", "identity").strip().lower()
    unpack = None
    if encoding in ("gzip", "deflate"):
        unpack = zlib.decompressobj(32 + zlib.MAX_WBITS)  # reads either wrapper
    elif encoding not in ("", "identity"):
        raise httpx.DecodingError("the answer is packed in a way we didn't ask for")
    body = bytearray()
    for piece in pieces:
        if time.monotonic() > deadline:
            raise httpx.ReadTimeout("the answer took too long")
        if unpack:
            try:
                piece = unpack.decompress(piece, max_bytes - len(body) + 1)
            except zlib.error as error:
                raise httpx.DecodingError("the answer is damaged") from error
        body += piece
        if len(body) > max_bytes:
            raise AnswerTooBig("the answer is too big")
    if unpack and not unpack.eof:
        raise httpx.DecodingError("the answer was cut off")
    return bytes(body)
