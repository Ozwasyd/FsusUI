#:property PublishAot=false

using System.IO.Compression;

if (args.Length != 1)
{
  Console.Error.WriteLine("Expected one unsigned NuGet package path.");
  return 1;
}

var package = Path.GetFullPath(args[0]);
var compressed = package + "." + Guid.NewGuid().ToString("N") + ".tmp";
try
{
  using (var input = File.OpenRead(package))
  using (var original = new ZipArchive(input, ZipArchiveMode.Read))
  {
    if (original.GetEntry(".signature.p7s") is not null)
    {
      return 0;
    }

    using var output = new FileStream(compressed, FileMode.CreateNew);
    using var archive = new ZipArchive(output, ZipArchiveMode.Create);
    foreach (var entry in original.Entries)
    {
      var copy = archive.CreateEntry(entry.FullName, CompressionLevel.SmallestSize);
      copy.LastWriteTime = entry.LastWriteTime;
      copy.ExternalAttributes = entry.ExternalAttributes;
      using var source = entry.Open();
      using var destination = copy.Open();
      source.CopyTo(destination);
    }
  }

  var originalSize = new FileInfo(package).Length;
  var compressedSize = new FileInfo(compressed).Length;
  if (compressedSize < originalSize)
  {
    File.Replace(compressed, package, null);
    Console.WriteLine($"Compressed {Path.GetFileName(package)} from {originalSize} to {compressedSize} bytes.");
  }
}
finally
{
  File.Delete(compressed);
}

return 0;
