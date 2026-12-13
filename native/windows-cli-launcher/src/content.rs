//! A single Get-Content producing only strings. Object formatting and arbitrary pipelines stay native.
use std::path::Path;

#[derive(Clone, Copy)]
enum Limit {
    Head(usize),
    Tail(usize),
}

pub(super) struct Read<'a> {
    paths: Vec<&'a str>,
    per_file: Option<Limit>,
    skip: usize,
    first: Option<usize>,
    raw: bool,
}

fn literal_path(path: &str) -> bool {
    let rest = if path.as_bytes().get(1) == Some(&b':') {
        if !path.as_bytes()[0].is_ascii_alphabetic() || !path[2..].starts_with(['/', '\\']) {
            return false;
        }
        &path[3..]
    } else {
        path
    };
    if rest.is_empty() || rest.starts_with(['/', '\\', '-', '~']) {
        return false;
    }
    rest.split(['/', '\\']).all(|part| {
        if matches!(part, "." | "..") {
            return true;
        }
        let base = part
            .split('.')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        !part.is_empty()
            && !part.ends_with([' ', '.'])
            && !matches!(base.as_str(), "aux" | "con" | "prn" | "nul")
            && !base.strip_prefix("com").is_some_and(device_number)
            && !base.strip_prefix("lpt").is_some_and(device_number)
            && part
                .chars()
                .all(|c| c.is_alphanumeric() || "-_. ".contains(c))
    })
}

fn device_number(n: &str) -> bool {
    n.chars().count() == 1 && n.chars().all(char::is_numeric)
}

fn number(word: &str) -> Option<usize> {
    let value = word.parse::<usize>().ok()?;
    (value.to_string() == word && value <= 1_000_000).then_some(value)
}

fn take_paths<'a>(mut input: &'a str, paths: &mut Vec<&'a str>) -> Option<&'a str> {
    loop {
        input = input.trim_start_matches([' ', '\t']);
        let (word, tail) = match input.chars().next()? {
            quote @ ('\'' | '"') => input[1..].split_once(quote)?,
            _ => {
                let idx = input.find([' ', '\t', ',']).unwrap_or(input.len());
                let (word, tail) = input.split_at(idx);
                if !word.is_ascii() {
                    return None;
                }
                (word, tail)
            }
        };
        if !literal_path(word) || paths.len() == 64 {
            return None;
        }
        paths.push(word);
        if let Some(next) = tail.trim_start_matches([' ', '\t']).strip_prefix(',') {
            input = next;
        } else {
            if !tail.is_empty() && !tail.starts_with([' ', '\t']) {
                return None;
            }
            return Some(tail);
        }
    }
}

pub(super) fn parse(script: &str) -> Option<Read<'_>> {
    if script.contains(['\r', '\n', ';']) {
        return None;
    }
    let (body, select) = script
        .split_once('|')
        .map_or((script, None), |(a, b)| (a, Some(b)));
    let mut read = Read {
        paths: Vec::new(),
        per_file: None,
        skip: 0,
        first: None,
        raw: false,
    };
    let mut input = body.get("Get-Content".len()..)?.trim_matches([' ', '\t']);
    while !input.is_empty() {
        let key = input.split([' ', '\t']).next()?;
        let tail = input[key.len()..].trim_start_matches([' ', '\t']);
        input = match key.to_ascii_lowercase().as_str() {
            "-raw" if !read.raw && read.per_file.is_none() => {
                read.raw = true;
                tail
            }
            flag @ ("-first" | "-totalcount" | "-head" | "-tail")
                if !read.raw && read.per_file.is_none() =>
            {
                let arg = tail.split([' ', '\t']).next()?;
                let n = number(arg)?;
                if n == 0 {
                    return None;
                }
                read.per_file = Some(if flag == "-tail" {
                    Limit::Tail(n)
                } else {
                    Limit::Head(n)
                });
                &tail[arg.len()..]
            }
            "-path" | "-literalpath" if read.paths.is_empty() => take_paths(tail, &mut read.paths)?,
            _ if read.paths.is_empty() && !key.starts_with('-') => {
                take_paths(input, &mut read.paths)?
            }
            _ => return None,
        }
        .trim_start_matches([' ', '\t']);
    }
    if let Some(pipeline) = select {
        let mut tokens = pipeline.split([' ', '\t']).filter(|s| !s.is_empty());
        if read.raw || !tokens.next()?.eq_ignore_ascii_case("Select-Object") {
            return None;
        }
        let mut skip = None;
        while let Some(key) = tokens.next() {
            let count = number(tokens.next()?)?;
            match key.to_ascii_lowercase().as_str() {
                "-skip" if skip.is_none() => skip = Some(count),
                "-first" if read.first.is_none() && count > 0 => read.first = Some(count),
                _ => return None,
            }
        }
        if read.first.is_none() && skip.is_none() {
            return None;
        }
        read.skip = skip.unwrap_or_default();
    }
    (!read.paths.is_empty()).then_some(read)
}

// Filesystem preflight is bounded, local and side-effect free. Never retry after publishing bytes.
impl Read<'_> {
    pub(super) fn prepare(&self) -> Option<Vec<u8>> {
        use std::io::Read;
        let mut budget = 4 * 1024 * 1024;
        let mut output = Vec::new();
        let mut skip = self.skip;
        let mut first = self.first.unwrap_or(usize::MAX);
        for path in &self.paths {
            let path = Path::new(path);
            let info = path.symlink_metadata().ok()?;
            if !info.is_file() || info.len() > budget {
                return None;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                // Reparse points, hidden/system files and offline placeholders need the provider.
                if info.file_attributes() & (0x400 | 0x2 | 0x4 | 0x1000) != 0 {
                    return None;
                }
            }
            let file = std::fs::File::open(path).ok()?;
            let mut bytes = Vec::new();
            file.take(budget + 1).read_to_end(&mut bytes).ok()?;
            // PowerShell's redirected host strips ANSI escapes.
            if bytes.len() as u64 != info.len() || bytes.contains(&0) || bytes.contains(&0x1b) {
                return None;
            }
            budget -= info.len();
            let text = std::str::from_utf8(&bytes).ok()?;
            let text = text.strip_prefix('\u{feff}').unwrap_or(text);
            if self.raw {
                if !text.is_empty() {
                    output.extend_from_slice(text.as_bytes());
                    output.extend_from_slice(b"\r\n");
                }
                continue;
            }
            if text.lines().any(|line| line.contains('\r')) {
                return None;
            }
            let (start, count) = match self.per_file {
                None => (0, usize::MAX),
                Some(Limit::Head(n)) => (0, n),
                Some(Limit::Tail(n)) => (text.lines().count().saturating_sub(n), n),
            };
            for line in text.lines().skip(start).take(count) {
                if skip > 0 {
                    skip -= 1;
                    continue;
                }
                if first == 0 {
                    return Some(output);
                }
                output.extend_from_slice(line.as_bytes());
                output.extend_from_slice(b"\r\n");
                first -= 1;
            }
        }
        Some(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn whole_read_or_native() {
        let read =
            parse("Get-Content 'a b.txt',c.txt -TotalCount 3 | Select-Object -Skip 2 -First 1")
                .unwrap();
        assert_eq!(read.paths, ["a b.txt", "c.txt"]);
        assert_eq!((read.skip, read.first), (2, Some(1)));
        for cmd in [
            "Get-Content *.ts",
            "Get-Content -Wait a",
            "Get-Content env:HOME",
            "Get-Content a,",
            "Get-Content foo > output",
            "Get-Content 'file'junk",
            "Get-Content 'a' | Select-Object -First 1 | cat",
            "Get-Content a -TotalCount 1 -Tail 1",
            "Get-Content 'NUL.txt'",
            "Get-Content a/b:stream",
            "Get-Content \\\\host\\file",
            "Get-Content $env:PATH",
            "Get-Content a | Select-Object -First $(echo 1)",
        ] {
            assert!(parse(cmd).is_none(), "{cmd}");
        }
    }
}
