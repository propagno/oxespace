//! Fast native Markdown outline & fenced code block extractor (`oxed-search`).

use oxed_protocol::{MarkdownCodeBlock, MarkdownHeading, MarkdownOutlineResult};

/// Extracts headings (with slugs & line numbers) and fenced code blocks from Markdown text.
pub fn parse_markdown_outline(content: &str) -> MarkdownOutlineResult {
    let mut headings = Vec::new();
    let mut code_blocks = Vec::new();
    let mut in_fence: Option<(String, usize, usize)> = None; // (lang, start_line, backticks)

    for (idx, line) in content.lines().enumerate() {
        let line_no = idx + 1;
        let trimmed = line.trim_start();

        if let Some((ref lang, start_line, fence_len)) = in_fence {
            let tick_count = trimmed.chars().take_while(|&c| c == '`').count();
            if tick_count >= fence_len && trimmed[tick_count..].trim().is_empty() {
                code_blocks.push(MarkdownCodeBlock {
                    language: lang.clone(),
                    start_line,
                    end_line: line_no,
                });
                in_fence = None;
            }
            continue;
        }

        let tick_count = trimmed.chars().take_while(|&c| c == '`').count();
        if tick_count >= 3 {
            let lang = trimmed[tick_count..]
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_string();
            in_fence = Some((lang, line_no, tick_count));
            continue;
        }

        let hashes = trimmed.chars().take_while(|&c| c == '#').count();
        if (1..=6).contains(&hashes) {
            let rest = &trimmed[hashes..];
            if rest.starts_with(' ') || rest.starts_with('\t') {
                let text = rest.trim().trim_end_matches('#').trim().to_string();
                if !text.is_empty() {
                    headings.push(MarkdownHeading {
                        level: hashes as u8,
                        slug: slugify(&text),
                        text,
                        line_number: line_no,
                    });
                }
            }
        }
    }

    MarkdownOutlineResult {
        headings,
        code_blocks,
    }
}

fn slugify(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_dash = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch.is_whitespace() || ch == '-' || ch == '_') && !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_end_matches('-').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_headings_and_ignores_hashes_inside_code_fences() {
        let md = "# Main Title\n\n```bash\n# Not a heading\necho hi\n```\n\n## Sub Section 2\n";
        let res = parse_markdown_outline(md);
        assert_eq!(res.headings.len(), 2);
        assert_eq!(res.headings[0].slug, "main-title");
        assert_eq!(res.headings[1].level, 2);
        assert_eq!(res.code_blocks.len(), 1);
        assert_eq!(res.code_blocks[0].language, "bash");
        assert_eq!(res.code_blocks[0].start_line, 3);
        assert_eq!(res.code_blocks[0].end_line, 6);
    }
}
