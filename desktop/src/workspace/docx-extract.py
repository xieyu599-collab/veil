"""Bounded, local DOCX projection. Input XML is data, never executed."""
import json
import pathlib
import sys
import zipfile
import xml.etree.ElementTree as ET

source = pathlib.Path(sys.argv[1])
prefix = str(source)
ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
with zipfile.ZipFile(source) as archive:
    def xml(name):
        try:
            item = archive.getinfo(name)
        except KeyError:
            return None
        if item.file_size > 16 * 1024 * 1024:
            raise ValueError('DOCX XML size limit')
        return ET.fromstring(archive.read(item))
    body = xml('word/document.xml')
    styles = xml('word/styles.xml')
    if body is None:
        raise ValueError('Missing DOCX body')
    paragraphs, formats = [], []
    characters = 0
    for index, p in enumerate(body.iter(ns + 'p')):
        if index >= 12000:
            raise ValueError('DOCX paragraph limit')
        text = ''.join(t.text or '' for t in p.iter(ns + 't'))
        characters += len(text)
        if characters > 1500000:
            raise ValueError('DOCX text limit')
        props = p.find(ns + 'pPr')
        style = props.find(ns + 'pStyle') if props is not None else None
        style_id = style.get(ns + 'val', '') if style is not None else ''
        paragraphs.append({'index': index, 'text': text, 'style': style_id})
        formats.append({'index': index, 'style': style_id,
            'paragraphProperties': ET.tostring(props, encoding='unicode') if props is not None else '',
            'runs': [{'text': ''.join(t.text or '' for t in r.iter(ns + 't')),
                'properties': ET.tostring(r.find(ns + 'rPr'), encoding='unicode') if r.find(ns + 'rPr') is not None else ''}
                for r in p.findall(ns + 'r')]})
    projections = {
        'content': {'paragraphs': paragraphs},
        'format': {'paragraphs': formats, 'styles': ET.tostring(styles, encoding='unicode') if styles is not None else '',
            'sections': [ET.tostring(s, encoding='unicode') for s in body.iter(ns + 'sectPr')]},
        'outline': {'paragraphCount': len(paragraphs), 'headings': [p for p in paragraphs if 'heading' in p['style'].lower() or '标题' in p['style']][:300]}}
    for kind, value in projections.items():
        pathlib.Path(prefix + '.' + kind + '.json').write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
