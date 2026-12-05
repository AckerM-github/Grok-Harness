//! ACP over stdio 的分帧：字节流 → 完整 JSON-RPC 消息。
//!
//! ACP 走 newline-delimited JSON，但读取粒度不可控：Windows 管道和 ConPTY
//! 都可能把一条消息拆成两段（半包），也可能一次给到三条（粘包）。这一层
//! 只做缓冲和切分，不解析 JSON —— 解析留给下一层，这样分帧可以单独测。

/// 累积字节、按换行切帧。
#[derive(Debug, Default)]
pub struct LineFramer {
    buf: Vec<u8>,
}

impl LineFramer {
    pub fn new() -> Self {
        Self { buf: Vec::new() }
    }

    /// 喂入一段字节，返回本次凑齐的完整帧（行尾 `\r` 已去掉，空行丢弃）。
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);

        let mut out = Vec::new();
        let mut start = 0usize;
        while let Some(off) = self.buf[start..].iter().position(|b| *b == b'\n') {
            let end = start + off;
            let line = trim_cr(&self.buf[start..end]);
            if !line.is_empty() {
                out.push(String::from_utf8_lossy(line).into_owned());
            }
            start = end + 1;
        }
        if start > 0 {
            self.buf.drain(..start);
        }
        out
    }

    /// 还没成帧的残余字节数：用来判超时，或排查对端没发换行。
    pub fn pending(&self) -> usize {
        self.buf.len()
    }
}

fn trim_cr(line: &[u8]) -> &[u8] {
    match line.last() {
        Some(b'\r') => &line[..line.len() - 1],
        _ => line,
    }
}

#[cfg(test)]
mod tests {
    use super::LineFramer;

    #[test]
    fn splits_one_frame_across_two_chunks() {
        let mut f = LineFramer::new();
        assert!(f.push(b"{\"id\":1,\"met").is_empty());
        assert_eq!(f.pending(), 12);
        assert_eq!(
            f.push(b"hod\":\"x\"}\n"),
            vec!["{\"id\":1,\"method\":\"x\"}"]
        );
        assert_eq!(f.pending(), 0);
    }

    #[test]
    fn splits_many_frames_in_one_chunk() {
        let mut f = LineFramer::new();
        assert_eq!(f.push(b"a\nb\nc\n"), vec!["a", "b", "c"]);
    }

    #[test]
    fn strips_crlf() {
        let mut f = LineFramer::new();
        assert_eq!(f.push(b"a\r\nb\r\n"), vec!["a", "b"]);
    }

    #[test]
    fn crlf_may_be_split_across_chunks() {
        let mut f = LineFramer::new();
        assert!(f.push(b"a\r").is_empty());
        assert_eq!(f.push(b"\n"), vec!["a"]);
    }

    #[test]
    fn ignores_blank_lines() {
        let mut f = LineFramer::new();
        assert!(f.push(b"\n\n\r\n").is_empty());
    }

    #[test]
    fn keeps_multibyte_utf8_intact_when_split() {
        let text = "{\"text\":\"中文\"}\n";
        let bytes = text.as_bytes();
        let cut = 8; // 落在「中」的第一个字节之后
        let mut f = LineFramer::new();
        assert!(f.push(&bytes[..cut]).is_empty());
        assert_eq!(f.push(&bytes[cut..]), vec!["{\"text\":\"中文\"}"]);
    }
}
