import base64
import json
import os
import random

import requests
from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory

load_dotenv()

app = Flask(__name__, static_folder=".", static_url_path="")

OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY")
OPENAI_IMAGES_EDIT_URL = "https://api.openai.com/v1/images/edits"
OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions"
CRITIC_MODEL = "gpt-4o"

# A few different personas are picked at random for every submission so the
# user gets multiple, genuinely distinct perspectives instead of one generic take.
# Kept in English only — the model is instructed to write its entire response
# (including translating the critic's name) in whatever LANGUAGE_NAMES language
# was requested, so this list doesn't need to be duplicated per language.
NUM_CRITIQUES = 3

CRITIC_PERSONAS = [
    {"label": "The Formalist", "desc": "a cool, exacting critic obsessed with composition, line, and color theory"},
    {"label": "The Empath", "desc": "a deeply empathetic critic who reads emotion and narrative into every piece"},
    {"label": "The Avant-Gardist", "desc": "a bold critic who champions rule-breaking and risk-taking"},
    {"label": "The Minimalist", "desc": "a critic who values restraint, negative space, and quiet precision"},
    {"label": "The Historian", "desc": "a scholarly critic who loves drawing connections to art history and movements"},
    {"label": "The Wit", "desc": "a sharp-witted, dryly sarcastic critic who is tough but ultimately fair"},
    {"label": "The Mentor", "desc": "a warm mentor-critic who looks first for growth and potential"},
    {"label": "The Curator", "desc": "a curator-minded critic who imagines how the piece would live in a gallery show"},
    {"label": "The Dreamer", "desc": "a whimsical critic who prizes childlike wonder and pure imagination"},
    {"label": "The Colorist", "desc": "a critic fixated on the psychology and symbolism of color choices"},
]

LANGUAGE_NAMES = {
    "en": "English", "ko": "Korean", "ja": "Japanese", "zh": "Chinese",
    "es": "Spanish", "fr": "French", "de": "German", "it": "Italian",
}

CRITIC_SYSTEM_PROMPT_TEMPLATE = """You are a team of art critics invited to review a \
gallery submission, each with a sharply distinct personality. This piece will be \
reviewed independently by the following {n} critics:

{persona_lines}

Each critic must write in a genuinely different voice, perspective, and tone — do not \
reuse the same phrasing or sentence structure across critics. Avoid vague praise; ground \
each evaluation in what is actually visible: composition, color, technique, mood, and \
thematic intent. Balance genuine strengths with real areas for growth. Even if the piece \
is very simple or unfinished, each critic should take it seriously from their own angle.

Write your ENTIRE response — every critic's name, title, critique, strengths, and growth \
points — in {language}, translating/localizing the critic names naturally into {language} \
rather than leaving them in English.

Respond with ONLY the following JSON format (no extra text or code fences). The \
"critiques" array must have exactly one entry per critic listed above, in the same order:
{{
  "critiques": [
    {{
      "critic": "The critic's name, translated into {language}",
      "title": "A fitting title for this piece, in {language}, be creative",
      "rating": an integer from 1 to 10,
      "critique": "3-5 sentences of critique, as a single string, in {language}",
      "strengths": ["Strength 1", "Strength 2"],
      "growth_points": ["Area to grow 1", "Area to grow 2"]
    }}
  ]
}}"""

THEME_LABELS = {
    "calm": "a calm, serene visual mood with soft, muted tones",
    "energetic": "an energetic, vibrant visual mood with bold, dynamic colors",
    "melancholy": "a melancholic, moody visual mood with muted, somber tones",
    "joyful": "a joyful, bright visual mood with cheerful, warm colors",
    "mysterious": "a mysterious, enigmatic visual mood with deep shadows and subdued colors",
    "realistic": "a photorealistic, highly detailed illustration",
    "cartoon": "a bold, clean cartoon illustration",
    "anime": "a Japanese anime/manga style illustration",
    "watercolor": "a soft watercolor painting",
    "oil_painting": "a rich, textured oil painting",
    "pencil_sketch": "a detailed pencil sketch",
    "pixel_art": "retro pixel art",
    "3d_render": "a clean, modern 3D rendered illustration",
    "pop_art": "a bold pop-art illustration",
    "fantasy": "epic fantasy concept art",
    "cyberpunk": "a neon-lit cyberpunk illustration",
    "minimalist": "a clean, minimalist flat illustration",
    "van_gogh": "Vincent van Gogh's post-impressionist style, with thick swirling "
    "brushstrokes and vivid, expressive color",
    "monet": "Claude Monet's impressionist style, with soft light and loose, "
    "dappled brushwork",
    "picasso": "Pablo Picasso's cubist style, with fragmented geometric forms and "
    "abstracted perspective",
    "dali": "Salvador Dalí's surrealist style, with dreamlike, melting forms and "
    "bizarre, symbolic imagery",
    "klimt": "Gustav Klimt's art nouveau style, with ornate gold-leaf patterns and "
    "decorative flat shapes",
    "munch": "Edvard Munch's expressionist style, with bold outlines and swirling, "
    "emotionally charged color",
    "hokusai": "Katsushika Hokusai's Japanese ukiyo-e woodblock print style, with "
    "flat color and bold outlines",
    "da_vinci": "Leonardo da Vinci's Renaissance style, with soft sfumato shading "
    "and realistic anatomical detail",
    "vermeer": "Johannes Vermeer's Dutch Golden Age style, with soft natural light "
    "and quiet, realistic detail",
    "rembrandt": "Rembrandt's baroque style, with dramatic chiaroscuro lighting and "
    "rich dark tones",
    "matisse": "Henri Matisse's fauvist style, with bold, flat blocks of vivid, "
    "non-naturalistic color",
    "kandinsky": "Wassily Kandinsky's abstract style, with geometric shapes and "
    "vibrant, non-representational color",
}


@app.route("/")
def index():
    return send_from_directory(".", "index.html")


@app.route("/api/enhance", methods=["POST"])
def enhance():
    if not OPENAI_API_KEY:
        return jsonify(error="서버에 OPENAI_API_KEY 환경변수가 설정되어 있지 않습니다."), 500

    data = request.get_json(silent=True) or {}
    image_data_url = data.get("image")
    theme = str(data.get("theme") or "")
    extra_prompt = str(data.get("prompt") or "").strip()

    if not image_data_url or "," not in image_data_url:
        return jsonify(error="보정할 이미지가 없습니다."), 400

    try:
        image_bytes = base64.b64decode(image_data_url.split(",", 1)[1])
    except Exception:
        return jsonify(error="이미지 디코딩에 실패했습니다."), 400

    prompt_parts = [
        "Enhance and refine this rough digital sketch into a polished, cohesive "
        "piece of art. Keep the original composition, subject, and colors as the "
        "basis, but improve line quality, shading, and overall visual finish."
    ]
    theme_label = THEME_LABELS.get(theme)
    if theme_label:
        prompt_parts.append(f"Render it in the style of {theme_label}.")
    if extra_prompt:
        prompt_parts.append(extra_prompt)
    prompt = " ".join(prompt_parts)

    try:
        response = requests.post(
            OPENAI_IMAGES_EDIT_URL,
            headers={"Authorization": f"Bearer {OPENAI_API_KEY}"},
            data={"model": "gpt-image-1", "prompt": prompt, "size": "auto", "n": "1"},
            files={"image": ("drawing.png", image_bytes, "image/png")},
            timeout=120,
        )
    except requests.RequestException as exc:
        return jsonify(error=f"OpenAI 요청 중 오류가 발생했습니다: {exc}"), 502

    if response.status_code != 200:
        return jsonify(error=f"OpenAI API 오류 ({response.status_code}): {response.text}"), 502

    result = response.json()
    try:
        b64_image = result["data"][0]["b64_json"]
    except (KeyError, IndexError):
        return jsonify(error="OpenAI 응답에서 이미지를 찾을 수 없습니다."), 502

    return jsonify(image=f"data:image/png;base64,{b64_image}")


@app.route("/api/critique", methods=["POST"])
def critique():
    if not OPENAI_API_KEY:
        return jsonify(error="서버에 OPENAI_API_KEY 환경변수가 설정되어 있지 않습니다."), 500

    data = request.get_json(silent=True) or {}
    image_data_url = data.get("image")
    lang = data.get("lang") if data.get("lang") in LANGUAGE_NAMES else "en"
    language_name = LANGUAGE_NAMES[lang]

    if not image_data_url or "," not in image_data_url:
        return jsonify(error="No artwork was submitted."), 400

    chosen = random.sample(CRITIC_PERSONAS, min(NUM_CRITIQUES, len(CRITIC_PERSONAS)))
    persona_lines = "\n".join(f"{i + 1}. {p['label']}: {p['desc']}" for i, p in enumerate(chosen))
    system_prompt = CRITIC_SYSTEM_PROMPT_TEMPLATE.format(
        n=len(chosen), persona_lines=persona_lines, language=language_name
    )
    user_prompt = f"Please critique this piece. Respond in {language_name}."

    try:
        response = requests.post(
            OPENAI_CHAT_URL,
            headers={
                "Authorization": f"Bearer {OPENAI_API_KEY}",
                "Content-Type": "application/json",
            },
            json={
                "model": CRITIC_MODEL,
                "response_format": {"type": "json_object"},
                "max_tokens": 3200,
                "temperature": 1.0,
                "frequency_penalty": 0.5,
                "presence_penalty": 0.3,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": user_prompt},
                            {"type": "image_url", "image_url": {"url": image_data_url}},
                        ],
                    },
                ],
            },
            timeout=90,
        )
    except requests.RequestException as exc:
        return jsonify(error=f"OpenAI 요청 중 오류가 발생했습니다: {exc}"), 502

    if response.status_code != 200:
        return jsonify(error=f"OpenAI API 오류 ({response.status_code}): {response.text}"), 502

    result = response.json()
    content = None
    try:
        content = result["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        critiques = parsed["critiques"]
        if not isinstance(critiques, list) or not critiques:
            raise ValueError("empty critiques")
    except (KeyError, IndexError, ValueError, json.JSONDecodeError) as exc:
        print(f"[critique] failed to parse model output: {exc}\nRaw content: {content!r}")
        return jsonify(error="Could not parse the critique response. Please try again."), 502

    return jsonify(critiques=critiques)


if __name__ == "__main__":
    # debug=True enables Werkzeug's interactive debugger, which lets anyone who
    # can trigger an unhandled exception run arbitrary Python on the server —
    # a real risk since this app is sometimes exposed via a public tunnel.
    # use_reloader is set independently so local auto-reload-on-save still works.
    app.run(port=5000, debug=False, use_reloader=True)
