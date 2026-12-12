using System.Globalization;
using FsusUI.Avalonia.Controls;

namespace FsusUI.Avalonia.HeadlessTests;

public class FsusMarkdownInputHashTests
{
  [Fact]
  public void DecimalFieldsMatchInvariantTextAcrossSignsAndDigitBoundaries()
  {
    const uint seed = 0xd5a23071;
    int[] values = [int.MinValue, -100, -10, -1, 0, 1, 9, 10, 11, 90, 99, 100, 101, 65536, int.MaxValue];
    foreach (var value in values)
    {
      var expected = Hash(seed, value.ToString(CultureInfo.InvariantCulture));
      Assert.Equal(expected, FsusMarkdownInputHelpers.HashInt(seed, value));
    }
  }

  [Fact]
  public void Base36IdentifiersPreservePrefixesAndLeadingDigitBoundaries()
  {
    const string prefix = "native:";
    uint[] values = [0, 1, 9, 10, 35, 36, 1295, 1296, 2176782335, 2176782336, uint.MaxValue];
    foreach (var value in values)
    {
      var expected = Base36(value);
      Assert.Equal(expected, FsusMarkdownInputHelpers.FormatBase36(value));
      Assert.Equal(prefix + expected, FsusMarkdownInputHelpers.FormatBase36WithPrefix(prefix, value));
    }
  }

  [Fact]
  public void NativeInputsHashCodeUnitsAndRetainEmptyFields()
  {
    var text = "a\u0301:\0😀\udfff中文\r\n";
    Assert.Equal(Base36(Hash(2166136261, text)), FsusMarkdownInputHelpers.HashText(text));
    foreach (var length in new[] { 0, 1, 7, 8, 9, 63, 64, 65, 4096 })
    {
      var value = new string('x', length);
      var input = new FsusMarkdownNativeEventInput
      {
        Kind = FsusMarkdownNativeEventKind.Input,
        Data = text,
        Revision = 99,
        Selection = new FsusMarkdownEditorSelection(9, 10),
        Value = value,
      };
      var expected = "native:" + Base36(Hash(2166136261, $"input::{text}::99:9:10:{value}"));
      Assert.Equal(expected, FsusMarkdownNativeEventMachine.EventIdentity(input));
      Assert.Equal(expected, FsusMarkdownNativeEventMachine.EventIdentity(input with { InputType = "", ClipboardIdentity = "" }));
    }
  }

  private static uint Hash(uint seed, string text)
  {
    foreach (var unit in text)
    {
      seed = unchecked((seed ^ unit) * 16777619u);
    }
    return seed;
  }

  private static string Base36(uint n) =>
    (n < 36 ? "" : Base36(n / 36)) + "0123456789abcdefghijklmnopqrstuvwxyz"[(int)(n % 36)];
}
