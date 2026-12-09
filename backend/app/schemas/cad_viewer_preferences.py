"""The per-person CAD viewer settings and the per-file `cad` choices (cad-lab-port-v2 card 3.10;
design D9, R4-5A, 21.1A).

`GET /v1/cad-viewer-preferences/current` answers the caller's saved settings (an object of the
fields they have set; an absent field means the lab viewer's default, 21.8C) and `PATCH` saves the
fields sent, field by field. The keys are the lab viewer's own (kyumi-CAD-lab src/preferences.js):
the Settings menu, the Measure switches, the snap choices, the view pill, the panel states and the
section plane colours. The database keeps the shape; the value rules live here, loosely: a bounded
string where the lab owns the vocabulary, the lab's bounds where it has numbers. The lab normalises
what it reads. Organization and user identity come from the authenticated principal, never the
payload.

Per person, per file (21.2C, 21.3A): the Display menu, Up axis and density ride the existing
`PUT /v1/file-versions/{id}/viewer-preferences` under a `cad` key (`CadViewerFileSettingsPatch`),
merged field by field.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator, model_validator
from pydantic_core import PydanticCustomError

Word = Annotated[StrictStr, Field(min_length=1, max_length=64)]
Colour = Annotated[StrictStr, Field(min_length=1, max_length=32)]
SpeedStep = Annotated[StrictInt, Field(ge=0, le=4)]  # the lab's SPEED_STEPS index
SnapKind = Literal["vertex", "endpoint", "centre", "midpoint", "on-edge", "on-face"]
# The view cube's Size slider value (view-cube-axes design 3): -1 (50%) to 1 (150%), 0 the default
# (100%), in steps of 0.05.
CubeSize = Annotated[float, Field(ge=-1, le=1)]
CUBE_SIZE_STEPS = 20  # steps per unit: 0.05 each


class _Patch(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    # The fields whose viewer default is "none" (3.10b, 4.2 part 1): null removes the saved key,
    # so the viewer reads its default again. Every other field refuses null (a setting is reset
    # by sending the viewer's default, never by clearing it).
    _NULL_CLEARS: ClassVar[frozenset[str]] = frozenset()

    @model_validator(mode="after")
    def _at_least_one_field_and_no_nulls(self) -> "_Patch":
        """A patch names the fields to save: at least one, none null but the clearable ones."""
        if not self.model_fields_set:
            raise PydanticCustomError("empty_patch", "Send at least one setting to save.")
        for name in self.model_fields_set:
            if getattr(self, name) is None and name not in self._NULL_CLEARS:
                raise PydanticCustomError("null_setting", "A setting cannot be null.")
        return self

    def fields_sent(self) -> dict[str, Any]:
        """The fields the client set, as JSON values (null for a cleared one)."""
        return self.model_dump(mode="json", exclude_unset=True)

    def split_sent(self) -> tuple[dict[str, Any], list[str]]:
        """(the fields to save, the keys to remove): a null in a clearable field is a removal."""
        sent = self.fields_sent()
        return ({name: value for name, value in sent.items() if value is not None},
                sorted(name for name, value in sent.items() if value is None))


class PlaneColours(BaseModel):
    """The section plane colours (the lab's card U6): a colour name per axis."""

    model_config = ConfigDict(extra="forbid")

    X: Colour
    Y: Colour
    Z: Colour


class CadViewerSettingsPatch(_Patch):
    """The fields a person may save; each optional. Only `lineColour` takes null (it clears the
    key); every other field refuses null."""

    # The Settings menu (the lab's SETTINGS_KEYS, less Up axis, which is per file).
    mouseScheme: Literal["onshape", "solidworks", "fusion", "creo"] | None = None
    inputDevice: Literal["auto", "mouse", "trackpad"] | None = None
    pivotChoice: Literal["cursor", "fit-target"] | None = None
    rotateStyle: Word | None = None
    reverseZoom: StrictBool | None = None
    transparentPicking: StrictBool | None = None
    units: Literal["mm", "cm", "m", "in"] | None = None
    precision: Literal["auto", "0", "1", "2", "3", "4", "6"] | None = None
    openIn: Word | None = None
    smoothCamera: StrictBool | None = None
    # The Keyboard line (the lab's card 2.62): which keys the labels and chords use; `auto` is
    # the detected system, the lab's default, never null.
    keyboard: Literal["auto", "mac", "windows"] | None = None
    orbitSpeed: SpeedStep | None = None
    zoomSpeed: SpeedStep | None = None
    keptLimit: Annotated[StrictInt, Field(ge=1, le=10)] | None = None
    gdtStandard: Word | None = None
    # Measure's mode (the lab's card 2.61), stored as gdtStandard is (a person key with no
    # Settings row); the lab's default is `inspect`, never null.
    measureMode: Literal["inspect", "aggregate_length", "aggregate_area"] | None = None
    planeColours: PlaneColours | None = None
    # The Measure switches and tag chips.
    legs: StrictBool | None = None
    runningDistance: StrictBool | None = None
    traceLine: StrictBool | None = None
    # null clears it: the lab's line colour default is null (it follows the theme).
    lineColour: Colour | None = None
    tagPickNames: StrictBool | None = None
    tagPartNames: StrictBool | None = None
    # The snap choices.
    snapping: StrictBool | None = None
    snapKinds: Annotated[list[SnapKind], Field(max_length=6)] | None = None
    # The view pill and the panel states (21.5A).
    viewNames: StrictBool | None = None
    viewPillOpen: StrictBool | None = None
    partsTreeOpen: StrictBool | None = None
    sideCardOpen: StrictBool | None = None
    # The view cube (view-cube-axes design 3): its navigation arrows and X, Y, Z arrows (on by
    # default) and its Size slider value.
    cubeArrows: StrictBool | None = None
    cubeAxes: StrictBool | None = None
    cubeSize: CubeSize | None = None

    _NULL_CLEARS = frozenset({"lineColour"})

    @field_validator("cubeSize", mode="before")
    @classmethod
    def _cube_size_is_a_number(cls, value: Any) -> Any:
        """A number only (never a boolean or a string)."""
        if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))):
            raise PydanticCustomError("cube_size", "The cube size is a number from -1 to 1.")
        return value

    @field_validator("cubeSize")
    @classmethod
    def _cube_size_on_a_step(cls, value: float | None) -> float | None:
        """On the slider's 0.05 steps, kept as that step's value."""
        if value is None:
            return value
        steps = round(value * CUBE_SIZE_STEPS)
        if abs(value * CUBE_SIZE_STEPS - steps) > 1e-6:
            raise PydanticCustomError("cube_size_step", "The cube size moves in steps of 0.05.")
        return steps / CUBE_SIZE_STEPS + 0.0


class CadViewerFileSettingsPatch(_Patch):
    """The per-file `cad` key: the Display menu, Up axis and density. Null clears `modelColour`
    (the lab's Original) and `density` (the viewer's default for mass); every other field refuses
    null."""

    displayMode: Literal["shaded-with-edges", "shaded", "wireframe"] | None = None
    # null clears it: the lab's Original (the file's own colours) is no saved model colour (CC86).
    modelColour: Colour | None = None
    treeGround: Word | None = None
    drawingsShown: Literal["with-pin", "all", "none"] | None = None
    gdtShown: StrictBool | None = None
    calloutsShown: StrictBool | None = None
    upAxis: Literal["X", "Y", "Z"] | None = None
    # null clears it: no density means the viewer's default for mass.
    density: Word | None = None

    _NULL_CLEARS = frozenset({"modelColour", "density"})


class CadViewerPreferences(BaseModel):
    """The caller's own settings: the fields set so far, and when they last changed."""

    model_config = ConfigDict(extra="forbid")

    settings: dict[str, Any] = Field(default_factory=dict)
    updated_at: datetime | None = None
