# Extraction Lab

A minimal page for working with an LLM on research papers: pick a model, chat, and see figures the model returns.

**Live:** https://gigi77789.github.io/extraction-lab/

- Runs entirely in your browser. It talks only to [OpenRouter](https://openrouter.ai) with your own API key.
- Your key, chats and uploaded papers are stored in this browser's local storage. They are never uploaded anywhere else.
- No hidden system prompt and no preset parameters. The model receives only your messages, plus the text of a paper if you attach one (as `Attached file: <name>` followed by the text).
- If the model's reply contains SVG, it is shown on the right. If it contains JSON with `nodes` (and optionally `edges`, `lanes`, `phases`), it is drawn as a swimlane knowledge map, and any `evidence[].quote` is checked against the attached paper.

`papers/Yao-Zhao-CHI26.txt` is the text of Yao, Zhao et al., *Exploring Collaboration Breakdowns Between Provider Teams and Patients in Post-Surgery Care*, CHI '26, doi:10.1145/3772318.3791960, published under CC BY 4.0.
