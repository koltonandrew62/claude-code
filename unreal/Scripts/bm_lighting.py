"""Per-mission lighting presets for BLACK MERIDIAN blockout maps.

Values follow unreal/docs/ART_DIRECTION.md (keep the two in sync). They are starting
points chosen for physically based units, NOT values tuned in a running editor:

  * Directional light in lux, colour temperature in Kelvin.
  * Exposure in EV100. Requires "Extend default luminance range in Auto Exposure settings"
    (r.DefaultFeature.AutoExposure.ExtendDefaultLuminanceRange=True), which is the UE5
    default and is set in unreal/Config/DefaultEngine.ini.
  * fog_color is written in *display* terms (0..1, what you want to see on screen) and is
    converted to luminance for the current exposure: L = c * 1.2 * 2^EV100. That keeps a
    night fog visible and a day fog from vanishing without hand-scaling every number.

Sun direction: `elevation` degrees above the horizon, `azimuth` degrees on the UE yaw
circle (0 = +X, 90 = +Y). The light points *from* that direction, so the actor's pitch is
-elevation and its yaw is azimuth + 180.
"""

# Default mission (and therefore lighting) per web level id.
LEVEL_DEFAULT_MISSION = {
    "harbor": "m01_silent_tide",
    "town": "m02_ash_market",
    "refinery": "m03_glass_desert",
    "mountain": "m05_white_static",
    "city": "m09_neon_rain",
    "facility": "m11_dawn_fence",
}

MISSION_LEVEL = {
    "m01_silent_tide": "harbor", "m02_ash_market": "town", "m03_glass_desert": "refinery",
    "m04_sandglass": "refinery", "m05_white_static": "mountain", "m06_iron_ladder": "mountain",
    "m07_riptide": "harbor", "m08_embers": "town", "m09_neon_rain": "city",
    "m10_glass_tower": "city", "m11_dawn_fence": "facility", "m12_black_meridian": "facility",
}

# Keys:
#   sun: elevation, azimuth, lux, kelvin, (optional) color (linear RGB tint applied on top)
#   sky_light: intensity scale for the real-time captured sky light
#   fog: density, falloff, color (display-space 0..1), start (cm), volumetric (bool),
#        extinction, albedo (0..1 RGB), sky_contrib (RGB scale of sky-atmosphere ambient in fog)
#   exposure: ev_min, ev_max, bias
#   grade: white_temp, white_tint, saturation, contrast, gamma, gain (RGB), shadows_tint (RGB offset),
#          bloom, vignette, grain, fringe
#   clouds: add a VolumetricCloud actor (default engine material - coverage must be tuned)
#   practical_scale: multiplier from game light intensity to UE candela for DT_LevelLights
PRESETS = {
    # Night harbor: deep teal + sodium orange. Clear sky, low moon, harbour mist on the water.
    "m01_silent_tide": dict(
        sun=dict(elevation=32, azimuth=215, lux=0.6, kelvin=9000, color=(0.75, 0.9, 1.0)),
        sky_light=0.35,
        fog=dict(density=0.035, falloff=0.35, color=(0.05, 0.12, 0.13), start=0, volumetric=True,
                 extinction=1.4, albedo=(0.62, 0.74, 0.76), sky_contrib=(0.6, 0.8, 0.85)),
        exposure=dict(ev_min=-1.5, ev_max=-0.5, bias=0.0),
        grade=dict(white_temp=5900, white_tint=-0.02, saturation=0.85, contrast=1.08, gamma=1.0,
                   gain=(0.97, 1.0, 1.02), shadows_tint=(0.0, 0.006, 0.008),
                   bloom=0.6, vignette=0.45, grain=0.15, fringe=0.15),
        clouds=False, practical_scale=40.0),
    # Dusk town: bleached ochre walls, low warm sun, long cool shadows. Dust in the air.
    "m02_ash_market": dict(
        sun=dict(elevation=7, azimuth=280, lux=4000, kelvin=3300),
        sky_light=1.0,
        fog=dict(density=0.02, falloff=0.18, color=(0.55, 0.38, 0.24), start=500, volumetric=True,
                 extinction=0.8, albedo=(0.92, 0.8, 0.66), sky_contrib=(1.0, 0.85, 0.7)),
        exposure=dict(ev_min=8.5, ev_max=10.0, bias=0.0),
        grade=dict(white_temp=6800, white_tint=0.0, saturation=0.95, contrast=1.05, gamma=1.0,
                   gain=(1.02, 1.0, 0.96), shadows_tint=(0.0, 0.002, 0.006),
                   bloom=0.7, vignette=0.35, grain=0.12, fringe=0.1),
        clouds=False, practical_scale=4.0),
    # Day sandstorm: everything ochre, sun a pale disc, visibility 60-120 m.
    "m03_glass_desert": dict(
        sun=dict(elevation=48, azimuth=140, lux=45000, kelvin=5600, color=(1.0, 0.9, 0.75)),
        sky_light=1.2,
        fog=dict(density=0.12, falloff=0.06, color=(0.72, 0.52, 0.3), start=0, volumetric=True,
                 extinction=3.0, albedo=(0.95, 0.78, 0.55), sky_contrib=(1.0, 0.75, 0.45)),
        exposure=dict(ev_min=12.0, ev_max=13.5, bias=0.3),
        grade=dict(white_temp=6900, white_tint=0.0, saturation=0.8, contrast=0.95, gamma=1.0,
                   gain=(1.03, 1.0, 0.93), shadows_tint=(0.006, 0.004, 0.0),
                   bloom=0.5, vignette=0.4, grain=0.2, fringe=0.1),
        clouds=False, practical_scale=1.0),
    # Dusk refinery, storm passed: clear air, burning tower from M03, hard orange rim light.
    "m04_sandglass": dict(
        sun=dict(elevation=9, azimuth=290, lux=8000, kelvin=3600),
        sky_light=1.0,
        fog=dict(density=0.012, falloff=0.2, color=(0.6, 0.42, 0.28), start=2000, volumetric=True,
                 extinction=0.6, albedo=(0.95, 0.82, 0.66), sky_contrib=(1.0, 0.9, 0.8)),
        exposure=dict(ev_min=9.5, ev_max=11.0, bias=0.0),
        grade=dict(white_temp=6900, white_tint=0.0, saturation=1.0, contrast=1.08, gamma=1.0,
                   gain=(1.03, 1.0, 0.95), shadows_tint=(0.0, 0.002, 0.007),
                   bloom=0.7, vignette=0.4, grain=0.12, fringe=0.1),
        clouds=False, practical_scale=4.0),
    # Day snow, overcast: cold slate + white, soft shadows, snowfall.
    "m05_white_static": dict(
        sun=dict(elevation=22, azimuth=160, lux=20000, kelvin=7000),
        sky_light=1.6,
        fog=dict(density=0.05, falloff=0.08, color=(0.74, 0.8, 0.86), start=0, volumetric=True,
                 extinction=1.5, albedo=(0.95, 0.97, 1.0), sky_contrib=(0.9, 0.95, 1.0)),
        exposure=dict(ev_min=11.5, ev_max=13.0, bias=0.5),
        grade=dict(white_temp=6200, white_tint=0.0, saturation=0.7, contrast=1.0, gamma=1.0,
                   gain=(0.97, 1.0, 1.03), shadows_tint=(0.0, 0.003, 0.008),
                   bloom=0.4, vignette=0.3, grain=0.12, fringe=0.05),
        clouds=True, practical_scale=1.0),
    # Night snow: near-black slate, snow caught in floodlights, cold sodium at the bunker.
    "m06_iron_ladder": dict(
        sun=dict(elevation=40, azimuth=60, lux=0.25, kelvin=9500, color=(0.8, 0.88, 1.0)),
        sky_light=0.25,
        fog=dict(density=0.06, falloff=0.12, color=(0.06, 0.07, 0.09), start=0, volumetric=True,
                 extinction=1.8, albedo=(0.9, 0.93, 1.0), sky_contrib=(0.5, 0.6, 0.7)),
        exposure=dict(ev_min=-2.0, ev_max=-1.0, bias=0.0),
        grade=dict(white_temp=5800, white_tint=0.0, saturation=0.65, contrast=1.1, gamma=1.0,
                   gain=(0.96, 1.0, 1.04), shadows_tint=(0.0, 0.003, 0.01),
                   bloom=0.6, vignette=0.5, grain=0.18, fringe=0.15),
        clouds=True, practical_scale=40.0),
    # Night storm harbor: no moon, rain sheets, lightning (animate the directional light).
    "m07_riptide": dict(
        sun=dict(elevation=50, azimuth=200, lux=0.15, kelvin=8000, color=(0.75, 0.88, 0.95)),
        sky_light=0.2,
        fog=dict(density=0.06, falloff=0.25, color=(0.05, 0.09, 0.1), start=0, volumetric=True,
                 extinction=2.0, albedo=(0.7, 0.8, 0.82), sky_contrib=(0.5, 0.65, 0.7)),
        exposure=dict(ev_min=-2.0, ev_max=-0.5, bias=0.0),
        grade=dict(white_temp=5800, white_tint=-0.02, saturation=0.75, contrast=1.12, gamma=1.0,
                   gain=(0.96, 1.0, 1.02), shadows_tint=(0.0, 0.006, 0.008),
                   bloom=0.6, vignette=0.5, grain=0.18, fringe=0.15),
        clouds=True, practical_scale=40.0),
    # Night town on fire: fire orange + smoke charcoal. Fires are the key light.
    "m08_embers": dict(
        sun=dict(elevation=30, azimuth=120, lux=0.3, kelvin=8500, color=(0.8, 0.85, 1.0)),
        sky_light=0.25,
        fog=dict(density=0.03, falloff=0.2, color=(0.12, 0.07, 0.04), start=0, volumetric=True,
                 extinction=1.6, albedo=(0.55, 0.5, 0.45), sky_contrib=(0.6, 0.5, 0.45)),
        exposure=dict(ev_min=-1.0, ev_max=0.5, bias=0.0),
        grade=dict(white_temp=6800, white_tint=0.0, saturation=0.9, contrast=1.12, gamma=1.0,
                   gain=(1.03, 1.0, 0.95), shadows_tint=(0.004, 0.002, 0.0),
                   bloom=0.8, vignette=0.45, grain=0.15, fringe=0.15),
        clouds=False, practical_scale=40.0),
    # Night city rain: wet asphalt + red/cyan signage. Reflections carry the frame.
    "m09_neon_rain": dict(
        sun=dict(elevation=35, azimuth=240, lux=0.2, kelvin=8000, color=(0.8, 0.88, 1.0)),
        sky_light=0.3,
        fog=dict(density=0.04, falloff=0.15, color=(0.06, 0.07, 0.09), start=0, volumetric=True,
                 extinction=1.5, albedo=(0.8, 0.82, 0.85), sky_contrib=(0.6, 0.65, 0.75)),
        exposure=dict(ev_min=-1.0, ev_max=0.5, bias=0.0),
        grade=dict(white_temp=6300, white_tint=0.0, saturation=0.95, contrast=1.1, gamma=1.0,
                   gain=(1.0, 1.0, 1.02), shadows_tint=(0.0, 0.003, 0.006),
                   bloom=0.9, vignette=0.4, grain=0.12, fringe=0.2),
        clouds=True, practical_scale=40.0),
    # Dawn city rain: grey-blue overcast with a warm crack on the eastern horizon.
    "m10_glass_tower": dict(
        sun=dict(elevation=4, azimuth=95, lux=2500, kelvin=3400),
        sky_light=1.2,
        fog=dict(density=0.035, falloff=0.12, color=(0.42, 0.44, 0.48), start=0, volumetric=True,
                 extinction=1.2, albedo=(0.85, 0.88, 0.92), sky_contrib=(0.85, 0.9, 1.0)),
        exposure=dict(ev_min=8.0, ev_max=9.5, bias=0.0),
        grade=dict(white_temp=6200, white_tint=0.0, saturation=0.85, contrast=1.05, gamma=1.0,
                   gain=(0.99, 1.0, 1.02), shadows_tint=(0.0, 0.002, 0.006),
                   bloom=0.7, vignette=0.4, grain=0.12, fringe=0.1),
        clouds=True, practical_scale=4.0),
    # Dawn facility fog: dawn rose + concrete grey. Shafts of light through ground fog.
    "m11_dawn_fence": dict(
        sun=dict(elevation=4, azimuth=80, lux=3000, kelvin=3000, color=(1.0, 0.86, 0.8)),
        sky_light=1.0,
        fog=dict(density=0.09, falloff=0.15, color=(0.62, 0.47, 0.42), start=0, volumetric=True,
                 extinction=2.2, albedo=(0.98, 0.9, 0.86), sky_contrib=(1.0, 0.85, 0.8)),
        exposure=dict(ev_min=8.5, ev_max=10.0, bias=0.2),
        grade=dict(white_temp=6600, white_tint=0.02, saturation=0.85, contrast=1.0, gamma=1.0,
                   gain=(1.02, 0.99, 0.98), shadows_tint=(0.003, 0.002, 0.004),
                   bloom=0.7, vignette=0.4, grain=0.12, fringe=0.1),
        clouds=False, practical_scale=4.0),
    # Day facility clear: hard white sun on concrete, warning amber/red at the silo.
    "m12_black_meridian": dict(
        sun=dict(elevation=42, azimuth=170, lux=90000, kelvin=5600),
        sky_light=1.0,
        fog=dict(density=0.008, falloff=0.2, color=(0.62, 0.68, 0.76), start=5000, volumetric=False,
                 extinction=1.0, albedo=(1.0, 1.0, 1.0), sky_contrib=(1.0, 1.0, 1.0)),
        exposure=dict(ev_min=13.5, ev_max=15.0, bias=0.0),
        grade=dict(white_temp=6500, white_tint=0.0, saturation=0.95, contrast=1.1, gamma=1.0,
                   gain=(1.0, 1.0, 1.0), shadows_tint=(0.0, 0.001, 0.003),
                   bloom=0.4, vignette=0.3, grain=0.1, fringe=0.05),
        clouds=False, practical_scale=1.0),
}


def preset_for(level_id=None, mission_id=None):
    if mission_id and mission_id in PRESETS:
        return mission_id, PRESETS[mission_id]
    mid = LEVEL_DEFAULT_MISSION.get((level_id or "").lower(), "m12_black_meridian")
    return mid, PRESETS[mid]


def fog_luminance(color, ev100):
    """Display-space colour -> fog inscattering luminance for a given exposure."""
    k = 1.2 * (2.0 ** ev100)
    return tuple(c * k for c in color)


def mid_ev(preset):
    e = preset["exposure"]
    return 0.5 * (e["ev_min"] + e["ev_max"])
