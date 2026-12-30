from langchain_core.messages import AIMessage
from langchain_openai import ChatOpenAI

from app.core.config import COACH_LLM_MODEL, LLM_API_KEY, LLM_BASE_URL, LLM_MODEL

NO_THINK_PREFILL = AIMessage(content="<think>\n\n</think>\n")


def make_fast_llm(max_tokens: int = 1200, timeout: int = 35) -> ChatOpenAI:
    return ChatOpenAI(
        base_url=LLM_BASE_URL,
        api_key=LLM_API_KEY,
        model=LLM_MODEL,
        temperature=0.0,
        timeout=timeout,
        max_retries=0,
        max_tokens=max_tokens,
    )


def make_agent_llm(timeout: int = 45) -> ChatOpenAI:
    return ChatOpenAI(
        base_url=LLM_BASE_URL,
        api_key=LLM_API_KEY,
        model=LLM_MODEL,
        temperature=0.0,
        timeout=timeout,
        max_retries=0,
    )


def make_coach_llm(disable_thinking: bool = True, streaming: bool = True, timeout: int = 45) -> ChatOpenAI:
    kwargs: dict = {
        "base_url": LLM_BASE_URL,
        "api_key": LLM_API_KEY,
        "model": COACH_LLM_MODEL,
        "temperature": 0.45,
        "timeout": timeout,
        "max_retries": 0,
        "streaming": streaming,
    }
    if disable_thinking:
        kwargs["extra_body"] = {"chat_template_kwargs": {"enable_thinking": False}}
    return ChatOpenAI(**kwargs)
