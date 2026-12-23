"""The models that a person may draw with on a key of their own: one entry for each pair of a provider and a model.

A run on an own key names one pair, which draws all three stages. The id of a pair is in the edition, in the ticket of the
relay and in the tab's list (``frontend/lib/ownKey/pairs.ts``, which also has the address and the one place that says who
allowed browsers in): a pair works when it is in both.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Pair:
    id: str
    provider: str  # as a person reads it
    label: str  # the model, as a person reads it
    model: str
    price_per_million: dict[str, float]  # US dollars for a million tokens: input, output, cache_read, cache_write
    price_source: str
    stage_caps_usd: dict[str, float]  # what one goal may cost before the worker ends it: understanding, plan, page

    @property
    def policy(self) -> dict[str, str]:
        """The models of a run, as an edition records them. The thinking levels are those of every run."""
        return {f"{stage}_model": self.model for stage in ("understanding", "plan", "page")}

    def cost(self, tokens: dict[str, int]) -> float:
        return sum(tokens.get(kind, 0) * price for kind, price in self.price_per_million.items()) / 1_000_000


PAIRS: dict[str, Pair] = {
    pair.id: pair
    for pair in (
        Pair(
            id="minimax-flash",
            provider="MiniMax",
            label="MiniMax M3.1 Flash",
            model="MiniMax-M3.1-Flash-Preview",
            price_per_million={"input": 0.3, "output": 1.2, "cache_read": 0.06, "cache_write": 0.0},
            price_source="estimate on MiniMax-M3 rates (no published price for MiniMax-M3.1-Flash-Preview)",
            stage_caps_usd={"understanding": 1.5, "plan": 1.5, "page": 0.8},
        ),
    )
}
