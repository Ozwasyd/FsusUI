using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;
using System.Collections.ObjectModel;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public sealed class FsusDateChangedEventArgs(
  DateOnly? oldValue,
  DateOnly? newValue) : EventArgs
{
  public DateOnly? OldValue { get; } = oldValue;
  public DateOnly? NewValue { get; } = newValue;
}

public sealed class FsusTimeChangedEventArgs(
  TimeOnly? oldValue,
  TimeOnly? newValue) : EventArgs
{
  public TimeOnly? OldValue { get; } = oldValue;
  public TimeOnly? NewValue { get; } = newValue;
}

public sealed record FsusDateShortcut(string Label, DateOnly Date);

public sealed record FsusCalendarDay(
  DateOnly Date,
  bool IsCurrentMonth,
  bool IsDisabled,
  bool IsSelected,
  bool IsInRange);

public sealed record FsusTimeSelectOption(
  TimeOnly Value,
  string Label,
  bool IsDisabled);

public class FsusCalendar : ContentControl
{
  private readonly List<FsusCalendarDay> visibleDays = [];
  private readonly ReadOnlyCollection<FsusCalendarDay> visibleDaysReadOnly;
  private string? cachedLocale;
  private CultureInfo? cachedCulture;

  public FsusCalendar()
  {
    visibleDaysReadOnly = visibleDays.AsReadOnly();
    FsusComponentClasses.SetBaseClasses(this, "fsus-calendar");
    Focusable = true;
    SyncState();
  }

  public event EventHandler<FsusDateChangedEventArgs>? SelectedDateChanged;

  public string? AccessibleName { get; set; }
  public DateOnly DisplayDate { get; set; } = new(2026, 1, 1);
  public DateOnly FocusedDate { get; set; } = new(2026, 1, 1);
  public DateOnly? SelectedDate { get; private set; }
  public DateOnly? RangeStart { get; private set; }
  public DateOnly? RangeEnd { get; private set; }
  public DayOfWeek FirstDayOfWeek { get; set; } = DayOfWeek.Monday;
  public string Format { get; set; } = "yyyy-MM-dd";
  public string Locale { get; set; } = "en-US";
  public Func<DateOnly, bool>? DisabledDate { get; set; }
  public IReadOnlyList<FsusCalendarDay> VisibleDays => visibleDaysReadOnly;

  public string DisplayText =>
    RangeStart is not null && RangeEnd is not null
      ? $"{FormatDate(RangeStart.Value)} - {FormatDate(RangeEnd.Value)}"
      : SelectedDate is { } selected
        ? FormatDate(selected)
        : string.Empty;

  public void RefreshDays()
  {
    visibleDays.Clear();
    var monthStart = new DateOnly(DisplayDate.Year, DisplayDate.Month, 1);
    var startDelta = ((int)monthStart.DayOfWeek - (int)FirstDayOfWeek + 7) % 7;
    var gridStart = monthStart.AddDays(-startDelta);
    for (var index = 0; index < 42; index++)
    {
      var date = gridStart.AddDays(index);
      visibleDays.Add(new FsusCalendarDay(
        date,
        date.Month == DisplayDate.Month,
        IsDisabled(date),
        SelectedDate == date,
        IsInRange(date)));
    }

    SyncState();
  }

  public bool SelectDate(DateOnly date)
  {
    if (IsDisabled(date))
    {
      return false;
    }

    var oldValue = SelectedDate;
    SelectedDate = date;
    FocusedDate = date;
    DisplayDate = new DateOnly(date.Year, date.Month, 1);
    RangeStart = null;
    RangeEnd = null;
    RefreshDays();
    if (oldValue != SelectedDate)
    {
      SelectedDateChanged?.Invoke(this, new FsusDateChangedEventArgs(oldValue, SelectedDate));
    }

    return true;
  }

  public bool SelectRange(DateOnly start, DateOnly end)
  {
    var (rangeStart, rangeEnd) = start <= end ? (start, end) : (end, start);
    for (var date = rangeStart; date <= rangeEnd; date = date.AddDays(1))
    {
      if (IsDisabled(date))
      {
        return false;
      }
    }

    RangeStart = rangeStart;
    RangeEnd = rangeEnd;
    SelectedDate = rangeStart;
    FocusedDate = rangeStart;
    DisplayDate = new DateOnly(rangeStart.Year, rangeStart.Month, 1);
    RefreshDays();
    return true;
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    FocusedDate = FsusDateNavigation.MoveFocus(FocusedDate, key);

    if (key == Key.Enter)
    {
      return ValueTask.FromResult(SelectDate(FocusedDate));
    }

    if (key is Key.Right or Key.Left or Key.Down or Key.Up)
    {
      DisplayDate = new DateOnly(FocusedDate.Year, FocusedDate.Month, 1);
      RefreshDays();
      return ValueTask.FromResult(true);
    }

    return ValueTask.FromResult(false);
  }

  private CultureInfo ResolveCulture()
  {
    if (cachedCulture is not null && string.Equals(cachedLocale, Locale, StringComparison.Ordinal))
    {
      return cachedCulture;
    }
    cachedLocale = Locale;
    cachedCulture = CultureInfo.GetCultureInfo(Locale);
    return cachedCulture;
  }

  protected string FormatDate(DateOnly date) =>
    date.ToDateTime(TimeOnly.MinValue).ToString(Format, ResolveCulture());

  private bool IsDisabled(DateOnly date) => DisabledDate?.Invoke(date) == true;

  private bool IsInRange(DateOnly date) =>
    RangeStart is not null &&
    RangeEnd is not null &&
    date >= RangeStart.Value &&
    date <= RangeEnd.Value;

  private void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-empty", SelectedDate is null && RangeStart is null);
    FsusComponentClasses.Ensure(this, "fsus-selected", SelectedDate is not null);
    FsusComponentClasses.Ensure(this, "fsus-range", RangeStart is not null && RangeEnd is not null);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, DisplayText));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Calendar);
    AutomationProperties.SetItemStatus(
      this,
      SelectedDate is { } selected
        ? $"selected {FormatDate(selected)}"
        : "empty");
  }
}

file static class FsusDateNavigation
{
  public static DateOnly MoveFocus(DateOnly date, Key key) => key switch
  {
    Key.Right => date.AddDays(1),
    Key.Left => date.AddDays(-1),
    Key.Down => date.AddDays(7),
    Key.Up => date.AddDays(-7),
    _ => date,
  };
}

public class FsusDatePicker : ContentControl
{
  private string? cachedLocale;
  private CultureInfo? cachedCulture;

  public FsusDatePicker()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-date-picker");
    Focusable = true;
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public DateOnly? Value { get; private set; }
  public DateOnly? SelectedValue => Value;
  public DateOnly? RangeStart { get; private set; }
  public DateOnly? RangeEnd { get; private set; }
  public DateOnly FocusedDate { get; set; } = new(2026, 1, 1);
  public string Format { get; set; } = "yyyy-MM-dd";
  public string Locale { get; set; } = "en-US";
  public bool IsClearable { get; set; }
  public FsusComponentSize Size { get; set; } = FsusComponentSize.Md;
  public Func<DateOnly, bool>? DisabledDate { get; set; }
  public Collection<FsusDateShortcut> Shortcuts { get; } = [];

  public string DisplayText =>
    RangeStart is not null && RangeEnd is not null
      ? $"{FormatDate(RangeStart.Value)} - {FormatDate(RangeEnd.Value)}"
      : Value is { } value
        ? FormatDate(value)
        : string.Empty;

  public bool SelectDate(DateOnly date)
  {
    if (DisabledDate?.Invoke(date) == true)
    {
      return false;
    }

    SetSelection(date);
    return true;
  }

  public bool SelectRange(DateOnly start, DateOnly end)
  {
    var (rangeStart, rangeEnd) = start <= end ? (start, end) : (end, start);
    for (var date = rangeStart; date <= rangeEnd; date = date.AddDays(1))
    {
      if (DisabledDate?.Invoke(date) == true)
      {
        return false;
      }
    }

    SetSelection(rangeStart, rangeEnd);
    return true;
  }

  public bool ApplyShortcut(string label)
  {
    for (var i = 0; i < Shortcuts.Count; i += 1)
    {
      if (Shortcuts[i].Label == label)
      {
        return SelectDate(Shortcuts[i].Date);
      }
    }
    return false;
  }

  public void ClearSelection()
  {
    if (!IsClearable || (Value is null && RangeStart is null))
    {
      return;
    }

    SetSelection(null);
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    FocusedDate = FsusDateNavigation.MoveFocus(FocusedDate, key);

    return key == Key.Enter
      ? ValueTask.FromResult(SelectDate(FocusedDate))
      : ValueTask.FromResult(key is Key.Right or Key.Left or Key.Down or Key.Up);
  }

  private void SetSelection(DateOnly? value, DateOnly? rangeEnd = null)
  {
    (Value, RangeStart, RangeEnd) = (value, rangeEnd.HasValue ? value : null, rangeEnd);
    FocusedDate = value.GetValueOrDefault(FocusedDate);
    SyncState();
  }

  private CultureInfo ResolveCulture()
  {
    if (cachedCulture is not null && string.Equals(cachedLocale, Locale, StringComparison.Ordinal))
    {
      return cachedCulture;
    }
    cachedLocale = Locale;
    cachedCulture = CultureInfo.GetCultureInfo(Locale);
    return cachedCulture;
  }

  private string FormatDate(DateOnly date) =>
    date.ToDateTime(TimeOnly.MinValue).ToString(Format, ResolveCulture());

  private void SyncState()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-empty", Value is null && RangeStart is null);
    FsusComponentClasses.Ensure(this, "fsus-selected", Value is not null);
    FsusComponentClasses.Ensure(this, "fsus-range", RangeStart is not null && RangeEnd is not null);
    FsusComponentClasses.Ensure(this, "fsus-clearable", IsClearable);
    var display = DisplayText;
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, display));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.ComboBox);
    AutomationProperties.SetItemStatus(
      this,
      string.IsNullOrEmpty(display) ? "empty" : $"selected {display}");
  }
}

public class FsusTimePicker : ContentControl
{
  private static readonly DateTime FixedReferenceDate = new(2000, 1, 1);
  private string? cachedLocale;
  private CultureInfo? cachedCulture;

  public FsusTimePicker()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-time-picker");
    Focusable = true;
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public TimeOnly? Value { get; private set; }
  public TimeOnly? SelectedValue => Value;
  public TimeOnly? RangeStart { get; private set; }
  public TimeOnly? RangeEnd { get; private set; }
  public TimeOnly FocusedTime { get; set; } = new(9, 0);
  public TimeSpan Step { get; set; } = TimeSpan.FromMinutes(30);
  public string Format { get; set; } = "HH:mm";
  public string Locale { get; set; } = "en-US";
  public bool IsClearable { get; set; }
  public FsusComponentSize Size { get; set; } = FsusComponentSize.Md;
  public Func<TimeOnly, bool>? DisabledTime { get; set; }

  public string DisplayText =>
    RangeStart is not null && RangeEnd is not null
      ? $"{FormatTime(RangeStart.Value)} - {FormatTime(RangeEnd.Value)}"
      : Value is { } value
        ? FormatTime(value)
        : string.Empty;

  public bool SelectTime(TimeOnly time)
  {
    if (DisabledTime?.Invoke(time) == true)
    {
      return false;
    }

    SetSelection(time);
    return true;
  }

  public bool SelectRange(TimeOnly start, TimeOnly end)
  {
    var (rangeStart, rangeEnd) = start <= end ? (start, end) : (end, start);
    if (DisabledTime?.Invoke(rangeStart) == true || DisabledTime?.Invoke(rangeEnd) == true)
    {
      return false;
    }

    SetSelection(rangeStart, rangeEnd);
    return true;
  }

  public void ClearSelection()
  {
    if (!IsClearable || (Value is null && RangeStart is null))
    {
      return;
    }

    SetSelection(null);
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    if (key == Key.Down)
    {
      FocusedTime = FocusedTime.Add(Step);
      return ValueTask.FromResult(true);
    }

    if (key == Key.Up)
    {
      FocusedTime = FocusedTime.Add(-Step);
      return ValueTask.FromResult(true);
    }

    return key == Key.Enter
      ? ValueTask.FromResult(SelectTime(FocusedTime))
      : ValueTask.FromResult(false);
  }

  private void SetSelection(TimeOnly? value, TimeOnly? rangeEnd = null)
  {
    (Value, RangeStart, RangeEnd) = (value, rangeEnd.HasValue ? value : null, rangeEnd);
    FocusedTime = value.GetValueOrDefault(FocusedTime);
    SyncState();
  }

  private CultureInfo ResolveCulture()
  {
    if (cachedCulture is not null && string.Equals(cachedLocale, Locale, StringComparison.Ordinal))
    {
      return cachedCulture;
    }
    cachedLocale = Locale;
    cachedCulture = CultureInfo.GetCultureInfo(Locale);
    return cachedCulture;
  }

  private string FormatTime(TimeOnly time) =>
    FixedReferenceDate.Add(time.ToTimeSpan()).ToString(Format, ResolveCulture());

  private void SyncState()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-empty", Value is null && RangeStart is null);
    FsusComponentClasses.Ensure(this, "fsus-selected", Value is not null);
    FsusComponentClasses.Ensure(this, "fsus-range", RangeStart is not null && RangeEnd is not null);
    FsusComponentClasses.Ensure(this, "fsus-clearable", IsClearable);
    var display = DisplayText;
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, display));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.ComboBox);
    AutomationProperties.SetItemStatus(
      this,
      string.IsNullOrEmpty(display) ? "empty" : $"selected {display}");
  }
}

public class FsusTimeSelect : ContentControl
{
  private static readonly string[] DefaultHourMinuteLabels = BuildDefaultHourMinuteLabels();

  private static string[] BuildDefaultHourMinuteLabels()
  {
    var labels = new string[24 * 60];
    for (var h = 0; h < 24; h += 1)
    {
      var h0 = (char)('0' + (h / 10));
      var h1 = (char)('0' + (h % 10));
      for (var m = 0; m < 60; m += 1)
      {
        labels[(h * 60) + m] = string.Create(5, (h0, h1, m), static (span, state) =>
        {
          span[0] = state.h0;
          span[1] = state.h1;
          span[2] = ':';
          span[3] = (char)('0' + (state.m / 10));
          span[4] = (char)('0' + (state.m % 10));
        });
      }
    }
    return labels;
  }

  private readonly List<FsusTimeSelectOption> options = [];
  private readonly ReadOnlyCollection<FsusTimeSelectOption> optionsReadOnly;
  private readonly Dictionary<TimeOnly, FsusTimeSelectOption> optionByTime = [];
  private string? cachedLocale;
  private CultureInfo? cachedCulture;

  public FsusTimeSelect()
  {
    optionsReadOnly = options.AsReadOnly();
    FsusComponentClasses.SetBaseClasses(this, "fsus-time-select");
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.ComboBox);
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public TimeOnly Start { get; set; } = new(9, 0);
  public TimeOnly End { get; set; } = new(18, 0);
  public TimeSpan Step { get; set; } = TimeSpan.FromMinutes(30);
  public TimeOnly? Value { get; private set; }
  public TimeOnly? SelectedValue => Value;
  public int HighlightedIndex { get; private set; } = -1;
  public string Format { get; set; } = "HH:mm";
  public string Locale { get; set; } = "en-US";
  public bool IsClearable { get; set; }
  public FsusComponentSize Size { get; set; } = FsusComponentSize.Md;
  public Func<TimeOnly, bool>? DisabledTime { get; set; }
  public IReadOnlyList<FsusTimeSelectOption> Options => optionsReadOnly;

  public string DisplayText =>
    Value is { } value
      ? FormatTime(value)
      : string.Empty;

  public void RefreshOptions()
  {
    options.Clear();
    optionByTime.Clear();
    var step = Step <= TimeSpan.Zero ? TimeSpan.FromMinutes(30) : Step;
    var culture = ResolveCulture();
    var useFastHourMinute =
      string.Equals(Format, "HH:mm", StringComparison.Ordinal) &&
      string.Equals(culture.DateTimeFormat.TimeSeparator, ":", StringComparison.Ordinal);
    var baseDate = new DateTime(2000, 1, 1);
    var disabledCallback = DisabledTime;
    var estimatedCount = End >= Start
      ? (int)((End - Start).Ticks / step.Ticks) + 1
      : 0;
    if (estimatedCount > options.Capacity)
    {
      options.Capacity = estimatedCount;
    }

    var time = Start;
    while (time <= End)
    {
      var label = useFastHourMinute && time.Second == 0 && time.Millisecond == 0
        ? DefaultHourMinuteLabels[(time.Hour * 60) + time.Minute]
        : baseDate.Add(time.ToTimeSpan()).ToString(Format, culture);
      var opt = new FsusTimeSelectOption(time, label, disabledCallback?.Invoke(time) == true);
      options.Add(opt);
      optionByTime.TryAdd(time, opt);
      var next = time.Add(step);
      if (next <= time)
      {
        break;
      }
      time = next;
    }

    HighlightedIndex = FindFirstEnabledIndex();
    SyncState();
  }

  public bool SelectTime(TimeOnly time)
  {
    RefreshOptionsIfNeeded();
    if (!optionByTime.TryGetValue(time, out var option) || option.IsDisabled)
    {
      return false;
    }

    Value = time;
    SyncState();
    return true;
  }

  public void ClearSelection()
  {
    if (!IsClearable || Value is null)
    {
      return;
    }

    Value = null;
    SyncState();
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    RefreshOptionsIfNeeded();
    if (key == Key.Down)
    {
      return ValueTask.FromResult(MoveHighlight(1));
    }

    if (key == Key.Up)
    {
      return ValueTask.FromResult(MoveHighlight(-1));
    }

    if (key == Key.Enter && HighlightedIndex >= 0 && HighlightedIndex < options.Count)
    {
      return ValueTask.FromResult(SelectTime(options[HighlightedIndex].Value));
    }

    return ValueTask.FromResult(false);
  }

  private void RefreshOptionsIfNeeded()
  {
    if (options.Count == 0)
    {
      RefreshOptions();
    }
  }

  private bool MoveHighlight(int delta)
  {
    if (options.Count == 0)
    {
      return false;
    }

    var current = HighlightedIndex < 0 ? -1 : HighlightedIndex;
    for (var step = 0; step < options.Count; step++)
    {
      current = (current + delta + options.Count) % options.Count;
      if (!options[current].IsDisabled)
      {
        HighlightedIndex = current;
        SyncState();
        return true;
      }
    }

    return false;
  }

  private int FindFirstEnabledIndex()
  {
    for (var index = 0; index < options.Count; index++)
    {
      if (!options[index].IsDisabled)
      {
        return index;
      }
    }

    return -1;
  }

  private CultureInfo ResolveCulture()
  {
    if (cachedCulture is not null && string.Equals(cachedLocale, Locale, StringComparison.Ordinal))
    {
      return cachedCulture;
    }
    cachedLocale = Locale;
    cachedCulture = CultureInfo.GetCultureInfo(Locale);
    return cachedCulture;
  }

  private string FormatTime(TimeOnly time)
  {
    var culture = ResolveCulture();
    if (string.Equals(Format, "HH:mm", StringComparison.Ordinal) &&
      string.Equals(culture.DateTimeFormat.TimeSeparator, ":", StringComparison.Ordinal) &&
      time.Second == 0 &&
      time.Millisecond == 0)
    {
      return DefaultHourMinuteLabels[(time.Hour * 60) + time.Minute];
    }
    return new DateTime(2000, 1, 1).Add(time.ToTimeSpan()).ToString(Format, culture);
  }

  private void SyncState()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-empty", Value is null);
    FsusComponentClasses.Ensure(this, "fsus-selected", Value is not null);
    FsusComponentClasses.Ensure(this, "fsus-clearable", IsClearable);
    var display = DisplayText;
    AutomationProperties.SetName(this, !string.IsNullOrEmpty(display)
      ? display
      : FsusComponentClasses.ResolveName(AccessibleName, display));
    AutomationProperties.SetItemStatus(
      this,
      string.IsNullOrEmpty(display) ? "empty" : $"selected {display}");
  }
}
