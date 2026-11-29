"""Request and response schemas.

The request models are the contract between the app and the server. The two
reply models, ScanResult and ChatReply, are also the exact JSON shape the model
is held to. It writes their fields in the order they appear here and reads each
field's description as its instruction for that field, so wording there is
prompt wording."""

import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

Mode = Literal["auto", "document", "fixit", "nutrition", "translate"]
Tab = Literal["cook", "ask"]
MediaType = Literal["image/jpeg", "image/png", "image/webp", "image/gif"]

USER_TEXT_MAX = 4000  # the input box stops here
ASSISTANT_TEXT_MAX = 20000  # a replayed reply is the whole JSON Berry produced

_LOCALE = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}")
_TIME_ZONE = re.compile(r"[A-Za-z][A-Za-z0-9_+-]{0,30}(/[A-Za-z0-9_+-]{1,30}){0,2}")


class _FromDevice(BaseModel):
    """Where and when the person is, as their browser reports it: a hint for
    units, dates and which country's rules apply. These strings end up in the
    prompt, so anything that does not look like a locale or a time zone name is
    dropped. Dropped, not refused: an odd browser should still get an answer."""

    locale: str | None = None
    time_zone: str | None = None

    @field_validator("locale", mode="before")
    @classmethod
    def _plausible_locale(cls, value):
        return value if isinstance(value, str) and _LOCALE.fullmatch(value) else None

    @field_validator("time_zone", mode="before")
    @classmethod
    def _plausible_time_zone(cls, value):
        return value if isinstance(value, str) and _TIME_ZONE.fullmatch(value) else None


class ScanRequest(_FromDevice):
    mode: Mode = "auto"
    media_type: MediaType = "image/jpeg"
    image_base64: str = Field(min_length=100)
    note: str = Field(default="", max_length=500)
    web_search: bool = False


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str = ""
    image_base64: str | None = Field(default=None, min_length=100)
    media_type: MediaType | None = None

    @model_validator(mode="after")
    def _check(self):
        limit = USER_TEXT_MAX if self.role == "user" else ASSISTANT_TEXT_MAX
        if len(self.text) > limit:
            raise ValueError(f"a {self.role} message can be at most {limit} characters")
        if self.image_base64 is not None:
            if self.role != "user":
                raise ValueError("images are only allowed on user messages")
            if self.media_type is None:
                raise ValueError("an image needs its media_type")
        return self


class ChatRequest(_FromDevice):
    tab: Tab = "ask"
    web_search: bool = False
    messages: list[ChatMessage] = Field(min_length=1, max_length=30)

    @model_validator(mode="after")
    def _check(self):
        if self.messages[0].role != "user":
            raise ValueError("the first message must be from the user")
        if self.messages[-1].role != "user":
            raise ValueError("the last message must be from the user")
        if sum(1 for m in self.messages if m.image_base64 is not None) > 2:
            raise ValueError("at most 2 images per request")
        return self


# --- what the model writes ----------------------------------------------------

class Source(BaseModel):
    title: str = Field(description="The page's name.")
    url: str = Field(description="The page's full address, starting with https://.")


class ScanResult(BaseModel):
    observed: list[str] = Field(
        description=(
            "The 3 to 6 things in the photo that your answer rests on. Copy text, numbers and "
            "codes exactly as written. For a thing rather than a text, say what you can see."
        )
    )
    unclear: list[str] = Field(
        description=(
            "Parts of the photo that matter to the answer and that you could not see or read "
            "for certain: blurred, cropped, hidden by glare, too small. Leave the list empty "
            "when everything you relied on was clear. Facts the photo simply does not contain "
            "belong in followUp, not here."
        )
    )
    category: str = Field(
        description="The kind of thing this is in two or three words, such as 'Utility bill' or 'Dishwasher error'."
    )
    title: str = Field(description="What this is, specific to this photo, in at most 8 words.")
    confidence: Literal["high", "medium", "low"] = Field(
        description=(
            "high: everything the answer rests on is clearly visible and you are sure what it is. "
            "medium: the main point is clear, but a detail is uncertain or assumed. "
            "low: the photo is too unclear, or the subject too ambiguous, to be sure."
        )
    )
    summary: str = Field(
        description="The answer in 2 or 3 plain sentences, starting with what the person most needs to know."
    )
    steps: list[str] = Field(
        description=(
            "What to do, in order: 3 to 6 steps, one action each, each starting with a verb. "
            "Empty when there is nothing to do."
        )
    )
    warnings: list[str] = Field(
        description=(
            "At most 2 risks to safety or money that apply to this exact situation, each saying "
            "what the risk is and how to avoid it. Empty when there are none. General disclaimers "
            "do not belong here, because people stop reading warnings that appear on everything."
        )
    )
    followUp: list[str] = Field(
        description="At most 2 short things to check or ask next. Empty when there are none."
    )
    retake: str = Field(
        description=(
            "If a better photo would change the answer, one sentence on how to take it, such as "
            "moving closer, adding light, or including the model label. Otherwise empty."
        )
    )
    sources: list[Source] = Field(
        description="Pages from your web search that the answer relies on. Empty when you did not search."
    )


class DishCard(BaseModel):
    id: str = Field(description="The dish name as a kebab-case slug.")
    name: str
    cuisine: str
    minutes: int = Field(description="Total time, start to plate.")
    serves: int
    difficulty: Literal["easy", "medium", "involved"]
    have: list[str] = Field(description="Their ingredients that this dish uses.")
    nice_to_add: list[str] = Field(description="Optional extras they did not mention. May be empty.")


class RecipeIngredient(BaseModel):
    item: str
    amount: str = Field(description="Quantity and unit, scaled to the number eating.")


class Recipe(BaseModel):
    name: str
    cuisine: str
    minutes: int
    serves: int
    ingredients: list[RecipeIngredient]
    steps: list[str] = Field(description="One action per step, in order, with times and temperatures where they matter.")


class ChatReply(BaseModel):
    message: str = Field(
        description=(
            "Your reply to the person in plain text, with \\n between short paragraphs. Start with "
            "the direct answer. Things to do go in steps, a recipe goes in recipe, and a menu goes "
            "in dishes, so do not repeat those here."
        )
    )
    steps: list[str] = Field(
        description=(
            "When the person has something to do: the actions in order, one per step, each "
            "starting with a verb. Empty otherwise, and empty when the steps are a recipe's."
        )
    )
    caution: str = Field(
        description=(
            "One specific risk to safety, money or legal standing that the person should know "
            "before acting, with how to avoid it. Empty when there is none. No general disclaimers."
        )
    )
    goal: str = Field(
        description=(
            "When you gave steps: the finish line in one sentence the person can check off, with a "
            "date or a number where that helps. Empty otherwise."
        )
    )
    dishes: list[DishCard] = Field(description="A menu of dish ideas, only when you are offering options. Empty otherwise.")
    recipe: Recipe | None = Field(description="One full recipe, only when you are giving one. Null otherwise.")
    chips: list[str] = Field(
        description="Up to 3 short replies the person might tap next, written as they would say them."
    )
    sources: list[Source] = Field(
        description="Pages from your web search that the answer relies on. Empty when you did not search."
    )
