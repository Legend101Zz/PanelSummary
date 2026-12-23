"""The models that a person may draw with on a key of their own: one entry for each pair of a provider and a model.

A run on an own key names one pair, which draws all three stages. The id of a pair is in the edition, in the ticket of the
relay and in the tab's list (``frontend/lib/ownKey/pairs.ts``, which also has the address and the one place that says who
allowed browsers in): a pair works when it is in both.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

# MiniMax-M3's prices, US dollars for a million tokens. The worker counts every call of the site's models at them
# (``packages/agent-runtime/src/goal-runtime.ts``), and so do the estimates, the free pages' budget and the site's receipts.
COUNTED_AT = {"input": 0.3, "output": 1.2, "cache_read": 0.06, "cache_write": 0.0}


def usd(tokens: dict[str, int], price_per_million: dict[str, float]) -> float:
    return sum(tokens.get(kind, 0) * price for kind, price in price_per_million.items()) / 1_000_000


@dataclass(frozen=True)
class Pair:
    id: str
    provider: str  # as a person reads it
    label: str  # the model, as a person reads it
    model: str
    price_per_million: dict[str, float]  # US dollars for a million tokens: input, output, cache_read, cache_write
    price_source: str
    estimate_share: float  # how much of an estimate a person is told: no price above is more than this share of COUNTED_AT's
    # What one goal may cost before the worker ends it: understanding, plan, page. The worker counts at COUNTED_AT's prices,
    # so with a cheaper model it stops before the person has paid that much.
    stage_caps_usd: dict[str, float]

    @property
    def policy(self) -> dict[str, str]:
        """The models of a run, as an edition records them. The thinking levels are those of every run."""
        return {f"{stage}_model": self.model for stage in ("understanding", "plan", "page")}

    def cost(self, tokens: dict[str, int]) -> float:
        return usd(tokens, self.price_per_million)

    def estimate(self, range_usd: dict[str, Any]) -> dict[str, float]:
        """What a person pays, of an estimate that was counted at COUNTED_AT's prices."""
        return {end: round(range_usd[end] * self.estimate_share, 2) for end in ("low", "high")}


PAIRS: dict[str, Pair] = {
    pair.id: pair
    for pair in (
        Pair(
            id="minimax-flash",
            provider="MiniMax",
            label="MiniMax M3.1 Flash",
            model="MiniMax-M3.1-Flash-Preview",
            price_per_million={"input": 0.15, "output": 0.6, "cache_read": 0.015, "cache_write": 0.0},
            price_source="MiniMax's price list, 24 December 2026",
            estimate_share=0.5,
            stage_caps_usd={"understanding": 1.5, "plan": 1.5, "page": 0.8},
        ),
    )
}
