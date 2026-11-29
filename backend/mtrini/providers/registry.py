"""Provider registry + factory. Agent code never imports a concrete provider."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from . import agent_cli as _agent_cli
from . import cloud as _cloud
from . import free as _free
from . import gemini_anthropic as _ga
from . import huggingface as _hf
from . import openai_compat as _compat


def build_provider(name: str, root: Path, settings: dict[str, Any] | None = None):
    from ..config import get_secret

    s = settings or {}
    if name == "local":
        return _cloud.LocalProvider(base_url=s.get("baseUrl", "http://localhost:8000/v1"),
                                    api_key=get_secret(root, "mtrini-local", "apiKey") or "")
    if name == "ollama":
        return _cloud.OllamaProvider(base_url=s.get("baseUrl", "http://localhost:11434/v1"),
                                     api_key=get_secret(root, "mtrini-ollama", "apiKey") or "")
    if name == "lmstudio":
        return _cloud.LMStudioProvider(base_url=s.get("baseUrl", "http://localhost:1234/v1"),
                                       api_key=get_secret(root, "mtrini-lmstudio", "apiKey") or "")
    if name == "custom":
        return _compat.OpenAICompatibleProvider(base_url=s.get("baseUrl", "http://localhost:8000/v1"),
                                                api_key=get_secret(root, "mtrini-custom", "apiKey") or "")
    if name == "openai":
        return _cloud.OpenAIProvider(api_key=get_secret(root, "mtrini-openai", "apiKey") or "")
    if name == "openrouter":
        return _cloud.OpenRouterProvider(api_key=get_secret(root, "mtrini-openrouter", "apiKey") or "")
    if name == "mistral":
        return _cloud.MistralProvider(api_key=get_secret(root, "mtrini-mistral", "apiKey") or "")
    if name == "deepseek":
        return _cloud.DeepSeekProvider(api_key=get_secret(root, "mtrini-deepseek", "apiKey") or "")
    if name == "groq":
        return _cloud.GroqProvider(api_key=get_secret(root, "mtrini-groq", "apiKey") or "")
    if name == "together":
        return _cloud.TogetherProvider(api_key=get_secret(root, "mtrini-together", "apiKey") or "")
    if name == "fireworks":
        return _cloud.FireworksProvider(api_key=get_secret(root, "mtrini-fireworks", "apiKey") or "")
    if name == "xai":
        return _cloud.XAIProvider(api_key=get_secret(root, "mtrini-xai", "apiKey") or "")
    if name == "cohere":
        return _cloud.CohereProvider(api_key=get_secret(root, "mtrini-cohere", "apiKey") or "")
    if name == "cerebras":
        return _cloud.CerebrasProvider(api_key=get_secret(root, "mtrini-cerebras", "apiKey") or "")
    if name == "deepinfra":
        return _cloud.DeepInfraProvider(api_key=get_secret(root, "mtrini-deepinfra", "apiKey") or "")
    if name == "nebius":
        return _cloud.NebiusProvider(api_key=get_secret(root, "mtrini-nebius", "apiKey") or "")
    if name == "sambanova":
        return _cloud.SambaNovaProvider(api_key=get_secret(root, "mtrini-sambanova", "apiKey") or "")
    if name == "novita":
        return _cloud.NovitaProvider(api_key=get_secret(root, "mtrini-novita", "apiKey") or "")
    if name == "siliconflow":
        return _cloud.SiliconFlowProvider(api_key=get_secret(root, "mtrini-siliconflow", "apiKey") or "")
    if name == "sdwebui":
        return _cloud.SDWebUIProvider(base_url=s.get("baseUrl", "http://127.0.0.1:7860"))
    if name == "azure":
        st = s if isinstance(s, dict) else {}
        return _cloud.AzureOpenAIProvider(
            base_url=st.get("baseUrl", ""),
            api_key=get_secret(root, "mtrini-azure", "apiKey") or "",
            api_version=st.get("apiVersion", "2024-10-21"))
    if name == "gemini":
        return _ga.GeminiProvider(api_key=get_secret(root, "mtrini-gemini", "apiKey") or "")
    if name == "anthropic":
        return _ga.AnthropicProvider(api_key=get_secret(root, "mtrini-anthropic", "apiKey") or "")
    if name == "huggingface":
        return _hf.HuggingFaceProvider(token=get_secret(root, "mtrini-hf", "token") or "")
    if name == "heabsy":
        return _free.HeabsyProvider(api_key=get_secret(root, "mtrini-heabsy", "apiKey") or "")
    if name == "free":
        return _free.FreeProvider()
    if name == "compiwer-free":
        return _free.CompiwerFreeProvider()
    if name == "compiwer-deepseek":
        return _free.CompiwerDeepSeekProvider()
    if name == "compiwer-glm":
        return _free.CompiwerGlmProvider()
    if name in _agent_cli.CLIS:  # your own Claude Code / Codex / Gemini CLI login
        return _agent_cli.AgentCLIProvider(name)
    if name.startswith("custom-"):  # one of your own OpenAI-compatible providers
        if not s.get("baseUrl"):
            raise ValueError(f"Custom provider {name} has no base URL. Edit it in Settings → Providers.")
        return _compat.OpenAICompatibleProvider(base_url=s["baseUrl"],
                                                api_key=get_secret(root, f"mtrini-{name}", "apiKey") or "")
    raise ValueError(f"Unknown provider: {name}")


PROVIDER_META = [
    {"id": "local", "label": "Local OpenAI-compatible server", "needsKey": False,
     "fields": ["baseUrl", "model"]},
    {"id": "ollama", "label": "Ollama (local)", "needsKey": False,
     "fields": ["baseUrl", "model"], "defaultBaseUrl": "http://localhost:11434/v1"},
    {"id": "lmstudio", "label": "LM Studio (local)", "needsKey": False,
     "fields": ["baseUrl", "model"], "defaultBaseUrl": "http://localhost:1234/v1"},
    {"id": "custom", "label": "Custom OpenAI-compatible API", "needsKey": True,
     "fields": ["baseUrl", "model"]},
    {"id": "openai", "label": "OpenAI", "needsKey": True},
    {"id": "gemini", "label": "Google Gemini", "needsKey": True},
    {"id": "anthropic", "label": "Anthropic", "needsKey": True},
    {"id": "openrouter", "label": "OpenRouter", "needsKey": True},
    {"id": "mistral", "label": "Mistral AI", "needsKey": True},
    {"id": "deepseek", "label": "DeepSeek", "needsKey": True},
    {"id": "groq", "label": "Groq", "needsKey": True},
    {"id": "together", "label": "Together AI", "needsKey": True},
    {"id": "fireworks", "label": "Fireworks AI", "needsKey": True},
    {"id": "xai", "label": "xAI (Grok)", "needsKey": True},
    {"id": "cohere", "label": "Cohere", "needsKey": True},
    {"id": "cerebras", "label": "Cerebras", "needsKey": True},
    {"id": "deepinfra", "label": "DeepInfra", "needsKey": True},
    {"id": "nebius", "label": "Nebius", "needsKey": True},
    {"id": "sambanova", "label": "SambaNova", "needsKey": True},
    {"id": "novita", "label": "Novita", "needsKey": True},
    {"id": "siliconflow", "label": "SiliconFlow", "needsKey": True},
    {"id": "sdwebui", "label": "Stable Diffusion WebUI (local images)", "needsKey": False, "kind": "image",
     "fields": ["baseUrl", "model"], "defaultBaseUrl": "http://127.0.0.1:7860"},
    {"id": "azure", "label": "Azure OpenAI", "needsKey": True,
     "fields": ["baseUrl", "model", "apiVersion"],
     "hint": "Base URL = resource endpoint, Model = deployment name"},
    {"id": "huggingface", "label": "Hugging Face", "needsKey": True, "token": True},
    {"id": "heabsy", "label": "Heabsy (EU)", "needsKey": True,
     "hint": "Open-weight models on EU hardware. Keys: platform.heabsy.com"},
]

# Shown first, only when the free-model relay is configured.
FREE_META = {"id": "free", "label": _free.FREE_LABEL, "needsKey": False, "free": True,
             "defaultModel": _free.FREE_MODEL, "upgradeUrl": _free.HEABSY_UPGRADE_URL}
# Compiwer Free: Grok 4.7 with no key, shown first when its relay is set.
COMPIWER_META = {"id": "compiwer-free", "label": _free.COMPIWER_LABEL, "needsKey": False, "free": True,
                 "defaultModel": _free.COMPIWER_MODEL,
                 "hint": "Grok 4.7, free from Compiwer AI with a daily limit. No key needed."}
# Compiwer Free's second model: DeepSeek V4.1 Flash, also free and with its own relay.
COMPIWER_DEEPSEEK_META = {"id": "compiwer-deepseek", "label": _free.COMPIWER_DEEPSEEK_LABEL,
                          "needsKey": False, "free": True,
                          "defaultModel": _free.COMPIWER_DEEPSEEK_MODEL,
                          "hint": "DeepSeek V4.1 Flash, free from Compiwer AI with a daily limit. No key needed."}
# Compiwer Free's third model: GLM 5.3 Flash, also on 100miliongrok.
COMPIWER_GLM_META = {"id": "compiwer-glm", "label": _free.COMPIWER_GLM_LABEL,
                     "needsKey": False, "free": True,
                     "defaultModel": _free.COMPIWER_GLM_MODEL,
                     "hint": "GLM 5.3 Flash, free from Compiwer AI with a daily limit. No key needed."}


def supports_reasoning(provider: str, model: str) -> bool:
    """Whether Mtrini sends a native thinking control for this model (the effort picker shows only then)."""
    m = (model or "").lower()
    if provider in ("openai", "azure"):
        return bool(re.match(r"(o\d|gpt-5)", m))
    if provider == "anthropic":
        return not (m.startswith("claude-3") and not m.startswith("claude-3-7"))
    if provider == "gemini":
        return bool(re.search(r"gemini-(2\.5|[3-9])", m))
    return False


def provider_meta() -> list[dict[str, Any]]:
    from ..config import custom_providers

    custom = [{"id": c["id"], "label": c["label"], "needsKey": False, "custom": True, "baseUrl": c["baseUrl"],
               "fields": ["baseUrl", "model"], "hint": "Your own OpenAI-compatible provider; the key is optional"}
              for c in custom_providers()]
    built_in = ([COMPIWER_META] if _free.compiwer_relay_url() else []) \
        + ([COMPIWER_DEEPSEEK_META] if _free.compiwer_deepseek_relay_url() else []) \
        + ([COMPIWER_GLM_META] if _free.compiwer_glm_relay_url() else []) \
        + ([FREE_META] if _free.free_relay_url() else [])
    return built_in + _agent_cli.meta() + PROVIDER_META + custom
