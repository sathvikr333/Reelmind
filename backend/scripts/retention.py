"""Which backups to keep: the newest 14, and the last one of each of the 6
latest months. Two weeks of detail, and half a year to notice a mistake.

Names carry their date (reelmind-remote-neondb-20261228-031500.dump...), so
this needs no other bookkeeping. A name without one is never deleted.
"""

import re
from collections.abc import Iterable

NEWEST = 14
MONTHS = 6
STAMP = re.compile(r"^reelmind-.+-(\d{8}-\d{6})\.dump(\.gpg)?$")


def to_delete(names: Iterable[str], newest: int = NEWEST, months: int = MONTHS) -> list[str]:
    dated = sorted(((m[1], name) for name in names if (m := STAMP.match(name))), reverse=True)
    keep = {name for _, name in dated[:newest]}
    last_of_month: dict[str, str] = {}
    for stamp, name in dated:  # newest first: the first one seen is the month's last
        last_of_month.setdefault(stamp[:6], name)
    keep.update(list(last_of_month.values())[:months])
    return [name for _, name in dated if name not in keep]
