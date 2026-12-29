"""Il profilo bundlato di ShareIsland e le opzioni di naming nate per lui:
lingue separate da " - ", pattern per tipo anche per le serie, audio della
traccia migliore nella lingua del tracker, gruppo di default."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from pymediainfo import MediaInfo

from nazgarr.library.mediainfo import summarize
from nazgarr.upload import profiles as upload_profiles
from nazgarr.upload.naming import build_name, detect, release_values, template_for, with_tracker_language
from nazgarr.upload.naming_rules import NamingRulesError, validate

MEDIAINFO = summarize(MediaInfo((Path(__file__).parent / "fixtures" / "mediainfo_remux.xml").read_text()), "x.mkv")
BUNDLED = upload_profiles._load_bundled_profile("shareisland")
SHRI_RULES = with_tracker_language(BUNDLED["upload"]["naming"], "it")


def _job(**extra):
    base = {"title": "17 Again", "year": 2009, "content_type": "movie", "kind": "movie", "seasons_json": "[]",
            "episode": None}
    return SimpleNamespace(**{**base, **extra})


def _track(language, fmt, channels, default=False, **extra):
    return {"language": language, "format": fmt, "channels": channels, "channel_layout": "L R C LFE Ls Rs",
            "default": default, **extra}


def test_bundled_profile_is_listed_and_its_rules_are_valid():
    assert "shareisland" in {p["key"] for p in upload_profiles.list_bundled_profiles()}
    validate(BUNDLED["upload"]["naming"])
    assert BUNDLED["upload"]["type_id"]["REMUX"] == 7


def test_remux_name_uses_the_italian_track_and_dash_separated_languages():
    detected = detect("17.Again.Ritorno.Al.Liceo.2009.REMUX.1080P.VU.AC3.ITA.TRUEHD.ENG.SUBS.ITA.ENG-MaTiTa")

    values = release_values(_job(), detected, MEDIAINFO, {}, SHRI_RULES, local_title="17 Again - Ritorno al liceo")

    # La traccia di default è TrueHD in inglese; quella italiana è DD 5.1.
    assert build_name(SHRI_RULES, values) == (
        "17 Again - Ritorno al liceo 2009 ITA - ENG 1080p BluRay REMUX VC-1 DD 5.1-MaTiTa"
    )


def test_without_a_group_the_name_says_nogroup_unless_cleared():
    detected = detect("La.grazia.2025.1080p.WEB-DL.DDP5.1.H.264")
    job = _job(title="La grazia", year=2025)

    named = release_values(job, detected, None, {}, SHRI_RULES)
    cleared = release_values(job, detected, None, {"cleared": ["group"]}, SHRI_RULES)

    assert build_name(SHRI_RULES, named) == "La grazia 2025 1080p WEB-DL DD+ 5.1 H.264-NoGroup"
    assert build_name(SHRI_RULES, cleared) == "La grazia 2025 1080p WEB-DL DD+ 5.1 H.264"


def test_series_use_their_pattern_for_the_type_without_the_year():
    detected = detect("Halo.S01.2160p.UHD.BluRay.REMUX.DV.HDR.HEVC.TrueHD.7.1.Atmos-TekMUX")
    job = _job(title="Halo", year=2022, content_type="tv", kind="season_pack", seasons_json=json.dumps([1]))

    values = release_values(job, detected, None, {}, SHRI_RULES)

    assert build_name(SHRI_RULES, values) == "Halo S01 2160p UHD BluRay REMUX DV HDR HEVC TrueHD 7.1 Atmos-TekMUX"
    assert template_for(SHRI_RULES, "REMUX", "tv") == SHRI_RULES["templates"]["tv.REMUX"]
    # Un tipo senza pattern per le serie usa quello delle serie.
    assert template_for(SHRI_RULES, "ENCODE", "tv") == SHRI_RULES["templates"]["tv"]


@pytest.mark.parametrize(("tracks", "expected"), [
    ([_track("it", "E-AC-3", 6)], "ITA"),
    ([_track("fr", "AC-3", 6)], "FRA"),
    ([_track("en", "AC-3", 6, default=True), _track("it", "AC-3", 6)], "ITA - ENG"),
    ([_track("it", "AC-3", 6), _track("en", "AC-3", 6), _track("de", "AC-3", 6)], "ITA - MULTI"),
])
def test_language_tags_follow_the_rules(tracks, expected):
    values = release_values(_job(), detect("Movie.2009.1080p.BluRay.x264-GRP"), {"audio": tracks}, {}, SHRI_RULES)

    assert values["audio_languages"] == expected


def test_best_italian_track_wins_over_the_default_one():
    tracks = [
        _track("en", "MLP FBA", 8, default=True, channel_layout="L R C LFE Ls Rs Lb Rb"),
        _track("it", "AC-3", 6),
        _track("it", "E-AC-3", 6, format_additional_features="JOC"),
    ]

    values = release_values(_job(), detect("Movie.2009.1080p.BluRay.x264-GRP"), {"audio": tracks}, {}, SHRI_RULES)

    assert values["audio"] == "DD+ 5.1 Atmos"


def test_without_a_track_in_the_tracker_language_the_default_one_is_used():
    tracks = [_track("fr", "AC-3", 6), _track("en", "E-AC-3", 6, default=True)]

    values = release_values(_job(), detect("Movie.2009.1080p.BluRay.x264-GRP"), {"audio": tracks}, {}, SHRI_RULES)

    assert values["audio"] == "DD+ 5.1"


@pytest.mark.parametrize("rules", [
    {"audio_track": "loudest"},
    {"default_group": 3},
    {"audio_languages": {"joiner": 1}},
])
def test_new_options_are_validated(rules):
    with pytest.raises(NamingRulesError):
        validate(rules)


def test_foreign_movie_category_for_a_movie_without_italian_audio():
    from nazgarr.torrents.catalog_categories import category_key, other_content_type

    categories = BUNDLED["upload"]["category_id"]
    assert categories[category_key("movie", categories, "missing")] == 28
    assert categories[category_key("movie", categories, "present")] == 1
    # Lingua delle tracce sconosciuta: nel dubbio la categoria normale.
    assert categories[category_key("movie", categories, "unknown")] == 1
    assert categories[category_key("tv", categories, "missing")] == 2
    # Un profilo senza movie_foreign: sempre movie.
    assert category_key("movie", {"movie": 1, "tv": 2}, "missing") == "movie"
    # Un film in Foreign Movie non è "dell'altro tipo" nel dupe check, una serie sì.
    assert not other_content_type(28, "movie", categories)
    assert other_content_type(28, "tv", categories)


@pytest.mark.parametrize(("release", "expected"), [
    ("Blade.Runner.1982.The.Final.Cut.1080p.BluRay.x264-GRP",
     "Blade Runner 1982 ITA - ENG The Final Cut 1080p BluRay x264-GRP"),
    ("Blade.Runner.The.Final.Cut.1982.1080p.BluRay.x264-GRP",
     "Blade Runner 1982 ITA - ENG The Final Cut 1080p BluRay x264-GRP"),
    ("Blade.Runner.1982.Final.Cut.Remastered.1080p.BluRay.x264-GRP",
     "Blade Runner 1982 ITA - ENG Final Cut Remastered 1080p BluRay x264-GRP"),
    ("Blade.Runner.1982.Directors.Cut.1080p.BluRay.x264-GRP",
     "Blade Runner 1982 ITA - ENG Director's Cut 1080p BluRay x264-GRP"),
])
def test_the_edition_goes_between_the_languages_and_the_resolution(release, expected):
    """§9.1, segnalato dall'utente il 2026-12-22: "The Final Cut" mancava."""
    job = _job(title="Blade Runner", year=1982)
    values = release_values(job, {**detect(release), "audio_languages": None}, None, {"audio_languages": "ITA - ENG"},
                            SHRI_RULES)

    assert build_name(SHRI_RULES, values) == expected


def test_a_cut_in_the_title_is_not_an_edition():
    job = _job(title="Urban Legends: Final Cut", year=2000)
    detected = detect("Urban.Legends.Final.Cut.2000.1080p.BluRay.x264-GRP")

    assert release_values(job, detected, None, {}, SHRI_RULES)["edition"] is None


def test_named_cuts_stay_out_of_the_other_trackers_names():
    itt = upload_profiles._load_bundled_profile("itt")["upload"]["naming"]
    detected = detect("Blade.Runner.1982.The.Final.Cut.1080p.BluRay.x264-GRP")

    for rules in (itt, None):
        assert release_values(_job(title="Blade Runner", year=1982), detected, None, {}, rules)["edition"] is None
