"""Extract formatted HTML from src/Regulatory/*.docx into src/legal/*.html."""
from __future__ import annotations

import html
from pathlib import Path

from docx import Document
from docx.enum.text import WD_PARAGRAPH_ALIGNMENT

ROOT = Path(__file__).resolve().parents[1]
REGULATORY_DIR = ROOT / 'src' / 'Regulatory'
OUT_DIR = ROOT / 'src' / 'legal'

MAPPING = {
    'Automatisor_Terms_of_Service.docx': 'terms.html',
    'Automatisor_Privacy_Policy.docx': 'privacy.html',
    'Automatisor_Cookie_Policy.docx': 'cookies.html',
}


def run_to_html(run) -> str:
    text = html.escape(run.text or '')
    if not text:
        return ''
    if run.bold and run.italic:
        return f'<strong><em>{text}</em></strong>'
    if run.bold:
        return f'<strong>{text}</strong>'
    if run.italic:
        return f'<em>{text}</em>'
    if run.underline:
        return f'<u>{text}</u>'
    return text


def paragraph_inner_html(paragraph) -> str:
    inner = ''.join(run_to_html(run) for run in paragraph.runs)
    if inner:
        return inner
    text = (paragraph.text or '').strip()
    return html.escape(text) if text else ''


def is_centered(paragraph) -> bool:
    alignment = paragraph.alignment
    if alignment is None and paragraph.paragraph_format is not None:
        alignment = paragraph.paragraph_format.alignment
    return alignment == WD_PARAGRAPH_ALIGNMENT.CENTER


def convert_docx_to_html(path: Path) -> str:
    doc = Document(str(path))
    parts: list[str] = ['<div class="policy-document">']
    in_list = False

    for idx, paragraph in enumerate(doc.paragraphs):
        text = (paragraph.text or '').strip()
        inner = paragraph_inner_html(paragraph)
        style = paragraph.style.name if paragraph.style else 'Normal'

        if not text and not inner:
            if in_list:
                parts.append('</ul>')
                in_list = False
            continue

        if style == 'List Paragraph':
            if not in_list:
                parts.append('<ul class="policy-list">')
                in_list = True
            parts.append(f'<li>{inner}</li>')
            continue

        if in_list:
            parts.append('</ul>')
            in_list = False

        centered = is_centered(paragraph)
        center_class = ' policy-center' if centered else ''

        if idx == 0:
            parts.append(f'<p class="policy-doc-title{center_class}">{inner}</p>')
        elif idx == 1:
            parts.append(f'<p class="policy-brand{center_class}">{inner}</p>')
        elif idx == 2:
            parts.append(f'<p class="policy-subtitle{center_class}">{inner}</p>')
        elif idx == 3 and text.startswith('Effective Date'):
            parts.append(f'<p class="policy-effective{center_class}">{inner}</p>')
        elif style == 'Heading 1':
            parts.append(f'<h3 class="policy-h1">{inner}</h3>')
        elif style == 'Heading 2':
            parts.append(f'<h4 class="policy-h2">{inner}</h4>')
        else:
            parts.append(f'<p class="policy-body{center_class}">{inner}</p>')

    if in_list:
        parts.append('</ul>')

    parts.append('</div>')
    return '\n'.join(parts)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for src_name, dst_name in MAPPING.items():
        src = REGULATORY_DIR / src_name
        if not src.exists():
            raise FileNotFoundError(src)
        html_doc = convert_docx_to_html(src)
        out = OUT_DIR / dst_name
        out.write_text(html_doc, encoding='utf-8')
        print(f'Wrote {out.name} ({len(html_doc)} chars)')


if __name__ == '__main__':
    main()
