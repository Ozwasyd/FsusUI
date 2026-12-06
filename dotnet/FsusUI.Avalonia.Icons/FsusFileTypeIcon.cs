using System.Runtime.CompilerServices;

namespace FsusUI.Avalonia.Icons;

/// <summary>
/// Resolves file names or extensions to stable generated icon resource keys for
/// compact tree rows and content presenters. Unknown input resolves to
/// <see cref="FsusIconKeys.File"/> so consumers always receive a renderable key.
/// </summary>
public static class FsusFileTypeIcon
{
  /// <summary>Stable fallback key returned for unknown or empty input.</summary>
  public const string FallbackResourceKey = FsusIconKeys.File;

  private const int MaxExtensionLength = 10;

  /// <summary>
  /// Resolves a file name or bare extension to its generated icon resource key.
  /// The last extension wins for compound names such as <c>archive.tar.gz</c>.
  /// </summary>
  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public static string Resolve(string? fileNameOrExtension) =>
    TryResolve(fileNameOrExtension, out var key) ? key : FallbackResourceKey;

  /// <summary>
  /// Attempts to resolve a file name or bare extension. Returns
  /// <c>false</c> for unknown, empty, or whitespace input; use
  /// <see cref="Resolve"/> when a stable fallback is preferred.
  /// </summary>
  public static bool TryResolve(string? fileNameOrExtension, out string resourceKey)
  {
    if (string.IsNullOrEmpty(fileNameOrExtension))
    {
      resourceKey = FallbackResourceKey;
      return false;
    }

    var span = fileNameOrExtension.AsSpan();
    var end = span.Length;
    while (end > 0 && char.IsWhiteSpace(span[end - 1]))
    {
      end -= 1;
    }

    if (end == 0)
    {
      resourceKey = FallbackResourceKey;
      return false;
    }

    // Scan backwards from the trimmed end for the last '.' (at most MaxExtensionLength + 1 chars
    // if a dot exists, or back to leading whitespace if no dot exists).
    var start = end - 1;
    var foundDot = false;
    var minDotProbe = Math.Max(0, end - MaxExtensionLength - 1);
    while (start >= minDotProbe)
    {
      var ch = span[start];
      if (ch == '.')
      {
        foundDot = true;
        start += 1;
        break;
      }
      if (char.IsWhiteSpace(ch))
      {
        for (var k = start - 1; k >= 0; k -= 1)
        {
          if (!char.IsWhiteSpace(span[k]))
          {
            resourceKey = FallbackResourceKey;
            return false;
          }
        }
        start += 1;
        break;
      }
      start -= 1;
    }

    if (!foundDot && minDotProbe > 0 && start < minDotProbe)
    {
      // Extension segment before any dot or leading whitespace already exceeds MaxExtensionLength.
      resourceKey = FallbackResourceKey;
      return false;
    }

    if (start < 0)
    {
      start = 0;
    }

    var len = end - start;
    if ((uint)(len - 1) >= MaxExtensionLength)
    {
      resourceKey = FallbackResourceKey;
      return false;
    }

    Span<char> lower = stackalloc char[MaxExtensionLength];
    for (var i = 0; i < len; i += 1)
    {
      var ch = span[start + i];
      if (ch > 0x7Fu)
      {
        resourceKey = FallbackResourceKey;
        return false;
      }
      lower[i] = (uint)(ch - 'A') <= ('Z' - 'A') ? (char)(ch | 0x20) : ch;
    }

    var resolved = MatchExtension(lower[..len]);
    if (resolved is not null)
    {
      resourceKey = resolved;
      return true;
    }

    resourceKey = FallbackResourceKey;
    return false;
  }

  private static string? MatchExtension(ReadOnlySpan<char> extension) =>
    extension switch
    {
      "md" or "markdown" or "mdown" or "mdx" or "mkd" => FsusIconKeys.FileMarkdown,
      "txt" or "text" or "log" => FsusIconKeys.FileText,
      "bash" or "bat" or "c" or "cc" or "clj" or "cmd" or "coffee" or "cpp" or "cs" or "cshtml" or
      "css" or "dart" or "fs" or "fsx" or "go" or "gradle" or "groovy" or "h" or "hpp" or "htm" or
      "html" or "java" or "js" or "jsx" or "kt" or "kts" or "less" or "lua" or "m" or "mm" or "php" or
      "pl" or "ps1" or "py" or "r" or "rb" or "rs" or "scala" or "scss" or "sh" or "sql" or "swift" or
      "ts" or "tsx" or "vb" or "vue" or "zig" => FsusIconKeys.FileCode,
      "avro" or "bson" or "cbor" or "cfg" or "conf" or "config" or "csv" or "db" or "env" or
      "graphql" or "gql" or "ini" or "json" or "json5" or "jsonc" or "ndjson" or "parquet" or
      "properties" or "proto" or "sqlite" or "toml" or "tsv" or "xml" or "yaml" or "yml" => FsusIconKeys.FileData,
      "ai" or "avif" or "bmp" or "eps" or "gif" or "heic" or "heif" or "ico" or "icns" or "jfif" or
      "jpeg" or "jpg" or "png" or "psd" or "svg" or "tif" or "tiff" or "webp" => FsusIconKeys.FileImage,
      "7z" or "apk" or "bz2" or "cab" or "deb" or "dmg" or "ear" or "gz" or "iso" or "jar" or "rar" or
      "rpm" or "tar" or "tgz" or "war" or "xz" or "zip" or "zst" => FsusIconKeys.FileArchive,
      "doc" or "docx" or "dot" or "dotx" or "epub" or "key" or "mobi" or "numbers" or "odp" or
      "ods" or "odt" or "pdf" or "pages" or "ppt" or "pptx" or "rtf" or "xls" or "xlsx" or "xlsm" => FsusIconKeys.FileDocument,
      _ => null,
    };
}
