import pytest


@pytest.fixture(autouse=True)
def _isolated_user_dir(tmp_path, monkeypatch):
    """Keep tests out of the real ~/.mtrini (provider settings, fallback secrets, install id),
    and away from the live free-model relay unless a test sets MTRINI_FREE_URL itself."""
    monkeypatch.setenv("MTRINI_HOME", str(tmp_path / "_home"))
    monkeypatch.delenv("MTRINI_FREE_URL", raising=False)
    monkeypatch.setattr("mtrini.providers.free.FREE_RELAY_URL", "")
    monkeypatch.delenv("MTRINI_COMPIWER_FREE_URL", raising=False)
    monkeypatch.setattr("mtrini.providers.free.COMPIWER_RELAY_URL", "")
    monkeypatch.setattr("mtrini.account.CLOUD_URL", "")  # and away from the live Mtrini Cloud
    monkeypatch.setattr("mtrini.providers.agent_cli._search", lambda exe: None)  # ignore CLIs installed here
    # Providers Mtrini Bots adds at run time (Logosynth) stay out of tests that did not ask for them.
    monkeypatch.setattr("mtrini.providers.registry.EXTRA_META", [])
    monkeypatch.setattr("mtrini.providers.registry.EXTRA_BUILDERS", {})
