using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Threading;

namespace FsusUI.Avalonia.Controls;

public enum FsusFormLabelPosition
{
  Right,
  Left,
  Top,
}

public enum FsusFormValidationState
{
  None,
  Validating,
  Success,
  Error,
}

public sealed record FsusFormValidationError(string FieldName, string Message);

public sealed class FsusFormValidationResult(
  bool isValid,
  IReadOnlyList<FsusFormValidationError> errors)
{
  public bool IsValid { get; } = isValid;

  public IReadOnlyList<FsusFormValidationError> Errors { get; } = errors;
}

public sealed class FsusFormFieldValidatedEventArgs(
  string fieldName,
  bool isValid,
  string message) : EventArgs
{
  public string FieldName { get; } = fieldName;

  public bool IsValid { get; } = isValid;

  public string Message { get; } = message;
}

public delegate string? FsusFormValidator(FsusFormItem field);

public delegate ValueTask<string?> FsusAsyncFormValidator(FsusFormItem field);

public class FsusForm : StackPanel
{
  public static readonly StyledProperty<FsusFormLabelPosition> LabelPositionProperty =
    AvaloniaProperty.Register<FsusForm, FsusFormLabelPosition>(
      nameof(LabelPosition),
      FsusFormLabelPosition.Right);

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusForm, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  public static readonly StyledProperty<bool> ScrollToErrorProperty =
    AvaloniaProperty.Register<FsusForm, bool>(nameof(ScrollToError));

  private readonly List<FsusFormItem> fields = [];
  private readonly Dictionary<string, List<FsusFormItem>> fieldsByName = new(StringComparer.Ordinal);
  private readonly List<Panel> observedNestedPanels = [];
  private readonly List<Control> observedNestedSingleChildHosts = [];
  private bool fieldsDirty;

  public FsusForm()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-form");
    Spacing = 12;
    Children.CollectionChanged += OnChildrenCollectionChanged;
    SyncClasses();
  }

  internal void MarkFieldsDirty()
  {
    fieldsDirty = true;
  }

  private void RegisterFieldInIndex(FsusFormItem field)
  {
    if (!fieldsByName.TryGetValue(field.FieldName, out var bucket))
    {
      bucket = new List<FsusFormItem>(1);
      fieldsByName.Add(field.FieldName, bucket);
    }
    bucket.Add(field);
  }

  private void OnChildrenCollectionChanged(
    object? sender,
    System.Collections.Specialized.NotifyCollectionChangedEventArgs e)
  {
    if (e.Action == System.Collections.Specialized.NotifyCollectionChangedAction.Add &&
      e.NewItems is not null &&
      e.NewStartingIndex == Children.Count - e.NewItems.Count)
    {
      var added = new List<FsusFormItem>(e.NewItems.Count);
      for (var i = 0; i < e.NewItems.Count; i += 1)
      {
        if (e.NewItems[i] is Control ctrl)
        {
          if (ctrl is not FsusFormItem)
          {
            ObserveNestedContainer(ctrl);
          }
          CollectFieldsInto(ctrl, added);
        }
      }
      for (var i = 0; i < added.Count; i += 1)
      {
        var field = added[i];
        field.OwnerForm = this;
        if (!string.IsNullOrWhiteSpace(field.FieldName))
        {
          fields.Add(field);
          RegisterFieldInIndex(field);
          field.ApplyFormState(LabelPosition, Size, !IsEnabled);
        }
      }
      return;
    }

    RefreshFormState();
  }

  public event EventHandler<FsusFormFieldValidatedEventArgs>? FieldValidated;

  public FsusFormLabelPosition LabelPosition
  {
    get => GetValue(LabelPositionProperty);
    set => SetValue(LabelPositionProperty, value);
  }

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public bool ScrollToError
  {
    get => GetValue(ScrollToErrorProperty);
    set => SetValue(ScrollToErrorProperty, value);
  }

  public IReadOnlyList<FsusFormItem> Fields => fields;

  public FsusFormItem? LastScrollTarget { get; private set; }

  public Task<FsusFormValidationResult> ValidateAsync() =>
    ValidateFieldsAsync(null, validateAll: true);

  public Task<FsusFormValidationResult> ValidateFieldAsync(string fieldName) =>
    ValidateFieldsAsync(fieldName, validateAll: false);

  private async Task<FsusFormValidationResult> ValidateFieldsAsync(string? fieldName, bool validateAll)
  {
    if (!validateAll && !string.IsNullOrWhiteSpace(fieldName))
    {
      if (fieldsDirty || !fieldsByName.TryGetValue(fieldName, out var bucket))
      {
        RefreshFormState();
        fieldsByName.TryGetValue(fieldName, out bucket);
      }

      if (bucket is null || bucket.Count == 0)
      {
        return new FsusFormValidationResult(true, Array.Empty<FsusFormValidationError>());
      }

      List<FsusFormValidationError>? singleErrors = null;
      for (var i = 0; i < bucket.Count; i += 1)
      {
        var error = await bucket[i].ValidateAsync();
        if (error is not null)
        {
          singleErrors ??= new List<FsusFormValidationError>(1);
          singleErrors.Add(error);
        }
      }

      return singleErrors is null
        ? new FsusFormValidationResult(true, Array.Empty<FsusFormValidationError>())
        : new FsusFormValidationResult(false, singleErrors);
    }

    if (fieldsDirty)
    {
      RefreshFormState();
    }
    var errors = new List<FsusFormValidationError>();
    for (var i = 0; i < fields.Count; i += 1)
    {
      var field = fields[i];
      if (!validateAll && field.FieldName != fieldName)
      {
        continue;
      }

      var error = await field.ValidateAsync();
      if (error is not null)
      {
        errors.Add(error);
      }
    }

    if (validateAll && ScrollToError && errors.Count > 0)
    {
      ScrollToFirstError();
    }

    return new FsusFormValidationResult(errors.Count == 0, errors);
  }

  public void ResetFields(IEnumerable<string>? fieldNames = null)
  {
    foreach (var field in FilterFields(fieldNames))
    {
      field.ResetField();
    }
  }

  public void ClearValidation(IEnumerable<string>? fieldNames = null)
  {
    foreach (var field in FilterFields(fieldNames))
    {
      field.ClearValidation();
    }
  }

  public FsusFormItem? ScrollToFirstError()
  {
    foreach (var field in fields)
    {
      FsusComponentClasses.Ensure(field, "fsus-scroll-target", false);
    }

    LastScrollTarget = fields.FirstOrDefault(
      field => field.ValidationState == FsusFormValidationState.Error);
    if (LastScrollTarget is null)
    {
      return null;
    }

    FsusComponentClasses.Ensure(LastScrollTarget, "fsus-scroll-target", true);
    LastScrollTarget.FocusField();
    return LastScrollTarget;
  }

  public void RefreshFormState()
  {
    fieldsDirty = false;
    ClearNestedContainerObservers();
    SyncClasses();
    var nextFields = new List<FsusFormItem>(Children.Count);
    for (var i = 0; i < Children.Count; i += 1)
    {
      if (Children[i] is not FsusFormItem)
      {
        ObserveNestedContainer(Children[i]);
      }
      CollectFieldsInto(Children[i], nextFields);
    }

    var nextSet = new HashSet<FsusFormItem>(nextFields.Count);
    for (var i = nextFields.Count - 1; i >= 0; i -= 1)
    {
      if (string.IsNullOrWhiteSpace(nextFields[i].FieldName))
      {
        nextFields[i].OwnerForm = this;
        nextFields.RemoveAt(i);
      }
      else
      {
        nextSet.Add(nextFields[i]);
      }
    }

    for (var i = 0; i < fields.Count; i += 1)
    {
      if (!nextSet.Contains(fields[i]))
      {
        fields[i].OwnerForm = null;
      }
    }

    fields.Clear();
    fieldsByName.Clear();
    fields.AddRange(nextFields);

    for (var i = 0; i < fields.Count; i += 1)
    {
      var field = fields[i];
      field.OwnerForm = this;
      RegisterFieldInIndex(field);
      field.ApplyFormState(LabelPosition, Size, !IsEnabled);
    }
  }

  internal void NotifyFieldValidated(FsusFormItem field)
  {
    FieldValidated?.Invoke(
      this,
      new FsusFormFieldValidatedEventArgs(
        field.FieldName,
        field.ValidationState != FsusFormValidationState.Error,
        field.ErrorText));
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == LabelPositionProperty ||
      change.Property == SizeProperty ||
      change.Property == IsEnabledProperty)
    {
      RefreshFormState();
    }
  }

  private IEnumerable<FsusFormItem> FilterFields(IEnumerable<string>? fieldNames)
  {
    if (fieldsDirty)
    {
      RefreshFormState();
    }
    if (fieldNames is null)
    {
      return fields.ToArray();
    }

    var requested = new HashSet<string>(fieldNames, StringComparer.Ordinal);
    var matched = new List<FsusFormItem>(Math.Min(requested.Count, fields.Count));
    foreach (var name in requested)
    {
      if (fieldsByName.TryGetValue(name, out var bucket))
      {
        for (var i = 0; i < bucket.Count; i += 1)
        {
          matched.Add(bucket[i]);
        }
      }
    }
    return matched;
  }

  private void ClearNestedContainerObservers()
  {
    for (var i = 0; i < observedNestedPanels.Count; i += 1)
    {
      observedNestedPanels[i].Children.CollectionChanged -= OnNestedChildrenChanged;
    }
    observedNestedPanels.Clear();
    for (var i = 0; i < observedNestedSingleChildHosts.Count; i += 1)
    {
      observedNestedSingleChildHosts[i].PropertyChanged -= OnNestedHostPropertyChanged;
    }
    observedNestedSingleChildHosts.Clear();
  }

  private void ObserveNestedContainer(Control control)
  {
    if (control is FsusFormItem)
    {
      return;
    }

    if (control is Panel panel)
    {
      panel.Children.CollectionChanged += OnNestedChildrenChanged;
      observedNestedPanels.Add(panel);
      for (var i = 0; i < panel.Children.Count; i += 1)
      {
        ObserveNestedContainer(panel.Children[i]);
      }
    }

    if (control is ContentControl contentControl)
    {
      contentControl.PropertyChanged += OnNestedHostPropertyChanged;
      observedNestedSingleChildHosts.Add(contentControl);
      if (contentControl.Content is Control contentChild)
      {
        ObserveNestedContainer(contentChild);
      }
    }
    else if (control is Decorator decorator)
    {
      decorator.PropertyChanged += OnNestedHostPropertyChanged;
      observedNestedSingleChildHosts.Add(decorator);
      if (decorator.Child is not null)
      {
        ObserveNestedContainer(decorator.Child);
      }
    }
  }

  private void OnNestedChildrenChanged(
    object? sender,
    System.Collections.Specialized.NotifyCollectionChangedEventArgs e)
  {
    fieldsDirty = true;
  }

  private void OnNestedHostPropertyChanged(object? sender, AvaloniaPropertyChangedEventArgs e)
  {
    if (e.Property == ContentControl.ContentProperty || e.Property == Decorator.ChildProperty)
    {
      fieldsDirty = true;
    }
  }

  private static void CollectFieldsInto(Control control, List<FsusFormItem> destination)
  {
    if (control is FsusFormItem formItem)
    {
      destination.Add(formItem);
      return;
    }

    if (control is Panel panel)
    {
      for (var i = 0; i < panel.Children.Count; i += 1)
      {
        CollectFieldsInto(panel.Children[i], destination);
      }
    }

    var singleChild = control switch
    {
      ContentControl { Content: Control content } => content,
      Decorator decorator => decorator.Child,
      _ => null,
    };
    if (singleChild is not null)
    {
      CollectFieldsInto(singleChild, destination);
    }
  }

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
  }
}

public class FsusFormItem : ContentControl
{
  public static readonly StyledProperty<string> FieldNameProperty =
    AvaloniaProperty.Register<FsusFormItem, string>(nameof(FieldName), string.Empty);

  public static readonly StyledProperty<string> LabelProperty =
    AvaloniaProperty.Register<FsusFormItem, string>(nameof(Label), string.Empty);

  public static readonly StyledProperty<string> HelpTextProperty =
    AvaloniaProperty.Register<FsusFormItem, string>(nameof(HelpText), string.Empty);

  public static readonly StyledProperty<string> ErrorTextProperty =
    AvaloniaProperty.Register<FsusFormItem, string>(nameof(ErrorText), string.Empty);

  public static readonly StyledProperty<bool> IsRequiredProperty =
    AvaloniaProperty.Register<FsusFormItem, bool>(nameof(IsRequired));

  public static readonly StyledProperty<bool> ShowMessageProperty =
    AvaloniaProperty.Register<FsusFormItem, bool>(nameof(ShowMessage), true);

  public static readonly StyledProperty<bool> InlineMessageProperty =
    AvaloniaProperty.Register<FsusFormItem, bool>(nameof(InlineMessage));

  public static readonly StyledProperty<FsusFormLabelPosition?> LabelPositionProperty =
    AvaloniaProperty.Register<FsusFormItem, FsusFormLabelPosition?>(
      nameof(LabelPosition));

  public static readonly StyledProperty<FsusComponentSize?> SizeProperty =
    AvaloniaProperty.Register<FsusFormItem, FsusComponentSize?>(nameof(Size));

  public static readonly StyledProperty<FsusFormValidationState> ValidationStateProperty =
    AvaloniaProperty.Register<FsusFormItem, FsusFormValidationState>(
      nameof(ValidationState),
      FsusFormValidationState.None);

  public static readonly StyledProperty<FsusFormValidator?> ValidatorProperty =
    AvaloniaProperty.Register<FsusFormItem, FsusFormValidator?>(nameof(Validator));

  public static readonly StyledProperty<FsusAsyncFormValidator?> AsyncValidatorProperty =
    AvaloniaProperty.Register<FsusFormItem, FsusAsyncFormValidator?>(
      nameof(AsyncValidator));

  private bool initialValueCaptured;
  private object? initialValue;
  private bool? enabledBeforeFormDisabled;
  private bool? fieldEnabledBeforeFormDisabled;
  private FsusFormLabelPosition effectiveLabelPosition = FsusFormLabelPosition.Right;
  private FsusComponentSize effectiveSize = FsusComponentSize.Md;

  public FsusFormItem()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-form-item");
    SyncClasses();
  }

  public FsusForm? OwnerForm { get; internal set; }

  public string FieldName
  {
    get => GetValue(FieldNameProperty);
    set => SetValue(FieldNameProperty, value);
  }

  public string Label
  {
    get => GetValue(LabelProperty);
    set => SetValue(LabelProperty, value);
  }

  public string HelpText
  {
    get => GetValue(HelpTextProperty);
    set => SetValue(HelpTextProperty, value);
  }

  public string ErrorText
  {
    get => GetValue(ErrorTextProperty);
    set => SetValue(ErrorTextProperty, value);
  }

  public bool IsRequired
  {
    get => GetValue(IsRequiredProperty);
    set => SetValue(IsRequiredProperty, value);
  }

  public bool ShowMessage
  {
    get => GetValue(ShowMessageProperty);
    set => SetValue(ShowMessageProperty, value);
  }

  public bool InlineMessage
  {
    get => GetValue(InlineMessageProperty);
    set => SetValue(InlineMessageProperty, value);
  }

  public FsusFormLabelPosition? LabelPosition
  {
    get => GetValue(LabelPositionProperty);
    set => SetValue(LabelPositionProperty, value);
  }

  public FsusComponentSize? Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public FsusFormValidationState ValidationState
  {
    get => GetValue(ValidationStateProperty);
    set => SetValue(ValidationStateProperty, value);
  }

  public FsusFormValidator? Validator
  {
    get => GetValue(ValidatorProperty);
    set => SetValue(ValidatorProperty, value);
  }

  public FsusAsyncFormValidator? AsyncValidator
  {
    get => GetValue(AsyncValidatorProperty);
    set => SetValue(AsyncValidatorProperty, value);
  }

  private IFsusFormFieldAdapter? fieldAdapter;

  /// <summary>
  /// Explicit strongly typed adapter for the hosted field control. When set it
  /// wins over the attached <see cref="FsusFormFieldAdapter.AdapterProperty"/>.
  /// FsusFormItem never owns or disposes the adapter; the reference is used
  /// only while this item hosts its field.
  /// </summary>
  public IFsusFormFieldAdapter? FieldAdapter
  {
    get => fieldAdapter;
    set
    {
      if (ReferenceEquals(fieldAdapter, value))
      {
        return;
      }

      fieldAdapter = value;
      initialValueCaptured = false;
      CaptureInitialValue();
      ApplySizeToField(effectiveSize);
    }
  }

  /// <summary>
  /// Last locatable adapter error (unsupported control, type mismatch, missing
  /// capability, ...). Cleared whenever an adapter operation succeeds. Unknown
  /// controls fail clearly through this property instead of silently no-op.
  /// </summary>
  public FsusFormFieldAdapterError? FieldAdapterError { get; private set; }

  public Control? FieldControl => Content as Control;

  public async ValueTask<FsusFormValidationError?> ValidateAsync()
  {
    var fieldName = await OnUiThreadAsync(() =>
    {
      CaptureInitialValue();
      SetValidationState(FsusFormValidationState.Validating, string.Empty);
      return FieldName;
    });
    var message = await OnUiThreadAsync(ResolveRequiredError);
    if (string.IsNullOrWhiteSpace(message) && Validator is not null)
    {
      message = await OnUiThreadAsync(() => Validator(this));
    }

    if (string.IsNullOrWhiteSpace(message) && AsyncValidator is not null)
    {
      message = await OnUiThreadAsync(async () => await AsyncValidator(this));
    }

    message = string.IsNullOrWhiteSpace(message) ? null : message;
    await OnUiThreadAsync(() =>
    {
      SetValidationState(
        message is null ? FsusFormValidationState.Success : FsusFormValidationState.Error,
        message ?? string.Empty);
      OwnerForm?.NotifyFieldValidated(this);
    });
    return message is null ? null : new FsusFormValidationError(fieldName, message);
  }

  public void ResetField()
  {
    if (initialValueCaptured)
    {
      ResetFieldValue(initialValue);
    }

    ClearValidation();
  }

  public void ClearValidation()
  {
    SetValidationState(FsusFormValidationState.None, string.Empty);
  }

  public void FocusField()
  {
    FieldControl?.Focus();
  }

  internal void ApplyFormState(
    FsusFormLabelPosition formLabelPosition,
    FsusComponentSize formSize,
    bool disabledByForm)
  {
    effectiveLabelPosition = LabelPosition ?? formLabelPosition;
    effectiveSize = Size ?? formSize;
    ApplyDisabledState(disabledByForm);
    ApplySizeToField(effectiveSize);
    CaptureInitialValue();
    SyncClasses();
    SyncFieldAutomation();
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == ContentProperty)
    {
      cachedBuiltInAdapter = null;
      cachedBuiltInAdapterControl = null;
      lastAutoField = null;
      initialValueCaptured = false;
      CaptureInitialValue();
      ApplySizeToField(effectiveSize);
      SyncFieldAutomation();
    }

    if (change.Property == FieldNameProperty)
    {
      OwnerForm?.MarkFieldsDirty();
    }

    if (isUpdatingValidationState &&
      (change.Property == ValidationStateProperty || change.Property == ErrorTextProperty))
    {
      return;
    }

    if (
      change.Property == FieldNameProperty ||
      change.Property == LabelProperty ||
      change.Property == HelpTextProperty ||
      change.Property == ErrorTextProperty ||
      change.Property == IsRequiredProperty ||
      change.Property == ShowMessageProperty ||
      change.Property == InlineMessageProperty ||
      change.Property == LabelPositionProperty ||
      change.Property == SizeProperty ||
      change.Property == ValidationStateProperty ||
      change.Property == IsEnabledProperty)
    {
      SyncClasses();
      SyncFieldAutomation();
    }

    if (change.Property == SizeProperty || change.Property == LabelPositionProperty)
    {
      OwnerForm?.RefreshFormState();
    }
  }

  private bool isUpdatingValidationState;
  private IFsusFormFieldAdapter? cachedBuiltInAdapter;
  private Control? cachedBuiltInAdapterControl;
  private StyledElement? lastAutoField;
  private string? lastAutoFieldName;
  private string? lastAutoFieldHelpText;
  private FsusFormValidationState lastAutoFieldState = (FsusFormValidationState)(-1);

  private void SetValidationState(
    FsusFormValidationState state,
    string message)
  {
    isUpdatingValidationState = true;
    try
    {
      ValidationState = state;
      ErrorText = message;
    }
    finally
    {
      isUpdatingValidationState = false;
    }
    ApplyInvalidStateToField(state == FsusFormValidationState.Error);
    SyncClasses();
    SyncFieldAutomation();
  }

  private string? ResolveRequiredError()
  {
    if (!IsRequired)
    {
      return null;
    }

    var read = GetFieldValue();
    if (!read.Status.IsSuccess)
    {
      var label = !string.IsNullOrWhiteSpace(Label) ? Label : FieldName;
      return $"{label} cannot be validated: {read.Status.Error!.Message}";
    }

    if (!IsEmptyFieldValue(read.Value))
    {
      return null;
    }

    var requiredLabel = !string.IsNullOrWhiteSpace(Label) ? Label : FieldName;
    return $"{requiredLabel} is required.";
  }

  private FsusFormFieldReadResult GetFieldValue()
  {
    var adapter = ResolveFieldAdapter();
    if (adapter is null)
    {
      var error = CreateUnsupportedAdapterError();
      SetFieldAdapterError(error);
      return FsusFormFieldReadResult.Failure(error);
    }

    var result = adapter.ReadValue();
    SetFieldAdapterError(result.Status.Error);
    return result;
  }

  private void ResetFieldValue(object? initialValue)
  {
    var adapter = ResolveFieldAdapter();
    if (adapter is null)
    {
      SetFieldAdapterError(CreateUnsupportedAdapterError());
      return;
    }

    SetFieldAdapterError(adapter.TryResetValue(initialValue).Error);
  }

  private void CaptureInitialValue()
  {
    if (initialValueCaptured || FieldControl is null)
    {
      return;
    }

    initialValue = GetFieldValue().Value;
    initialValueCaptured = true;
  }

  private IFsusFormFieldAdapter? ResolveFieldAdapter()
  {
    if (FieldAdapter is not null)
    {
      return FieldAdapter;
    }

    var control = FieldControl;
    if (control is Control attachedControl &&
      FsusFormFieldAdapter.GetAdapter(attachedControl) is { } attached)
    {
      return attached;
    }

    if (control is null)
    {
      return null;
    }
    if (ReferenceEquals(cachedBuiltInAdapterControl, control))
    {
      return cachedBuiltInAdapter;
    }
    cachedBuiltInAdapterControl = control;
    cachedBuiltInAdapter = Generated.BuiltInFormFieldAdapterRegistry.Resolve(control);
    return cachedBuiltInAdapter;
  }

  private void SetFieldAdapterError(FsusFormFieldAdapterError? error)
  {
    if (ReferenceEquals(FieldAdapterError, error))
    {
      return;
    }

    FieldAdapterError = error;
  }

  private FsusFormFieldAdapterError CreateUnsupportedAdapterError()
  {
    var controlType = FieldControl?.GetType();
    return new FsusFormFieldAdapterError(
      FsusFormFieldAdapterErrorKind.UnsupportedControl,
      $"No form field adapter is registered for control type {controlType?.Name ?? "null"}. " +
      "Provide an IFsusFormFieldAdapter explicitly through FsusFormItem.FieldAdapter " +
      "or FsusFormFieldAdapter.SetAdapter.",
      controlType);
  }

  private static bool IsEmptyFieldValue(object? value) =>
    value switch
    {
      null => true,
      string text => string.IsNullOrWhiteSpace(text),
      bool boolValue => !boolValue,
      Array array => array.Length == 0,
      System.Collections.ICollection collection => collection.Count == 0,
      _ => false,
    };

  private void ApplyDisabledState(bool disabledByForm)
  {
    var fieldControl = FieldControl;
    FsusControlAvailability.SyncDisabled(this, disabledByForm, ref enabledBeforeFormDisabled);
    if (fieldControl is not null)
    {
      FsusControlAvailability.SyncDisabled(fieldControl, disabledByForm, ref fieldEnabledBeforeFormDisabled);
    }
  }

  private void ApplySizeToField(FsusComponentSize size)
  {
    var control = FieldControl;
    if (control is null)
    {
      return;
    }

    var adapter = ResolveFieldAdapter();
    if (adapter is null)
    {
      SetFieldAdapterError(CreateUnsupportedAdapterError());
      return;
    }

    SetFieldAdapterError(adapter.TryApplySize(size).Error);
  }

  private void ApplyInvalidStateToField(bool isInvalid)
  {
    var adapter = ResolveFieldAdapter();
    if (adapter is null)
    {
      return;
    }

    var result = adapter.TryApplyInvalidState(isInvalid);
    if (result.Error?.Kind == FsusFormFieldAdapterErrorKind.MissingCapability)
    {
      return;
    }

    SetFieldAdapterError(result.Error);
  }

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, effectiveSize);
    FsusComponentClasses.Ensure(this, "fsus-required", IsRequired);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    FsusComponentClasses.Ensure(this, "fsus-inline-message", InlineMessage);
    FsusComponentClasses.Ensure(this, "fsus-show-message", ShowMessage);
    FsusComponentClasses.Ensure(
      this,
      "fsus-label-left",
      effectiveLabelPosition == FsusFormLabelPosition.Left);
    FsusComponentClasses.Ensure(
      this,
      "fsus-label-right",
      effectiveLabelPosition == FsusFormLabelPosition.Right);
    FsusComponentClasses.Ensure(
      this,
      "fsus-label-top",
      effectiveLabelPosition == FsusFormLabelPosition.Top);
    FsusComponentClasses.Ensure(
      this,
      "fsus-validating",
      ValidationState == FsusFormValidationState.Validating);
    FsusComponentClasses.Ensure(
      this,
      "fsus-success",
      ValidationState == FsusFormValidationState.Success);
    FsusComponentClasses.Ensure(
      this,
      "fsus-error",
      ValidationState == FsusFormValidationState.Error);
  }

  private void SyncFieldAutomation()
  {
    if (FieldControl is not StyledElement field)
    {
      return;
    }

    var fieldChanged = !ReferenceEquals(lastAutoField, field);
    lastAutoField = field;

    var label = Label;
    if (!string.IsNullOrWhiteSpace(label) &&
      (fieldChanged || !string.Equals(lastAutoFieldName, label, StringComparison.Ordinal)))
    {
      lastAutoFieldName = label;
      AutomationProperties.SetName(field, label);
    }

    var help = HelpText;
    var error = ErrorText;
    var hasHelp = !string.IsNullOrWhiteSpace(help);
    var hasError = !string.IsNullOrWhiteSpace(error);
    var helpText = hasHelp && hasError
      ? $"{help} {error}"
      : hasHelp
        ? help
        : hasError
          ? error
          : string.Empty;
    if (fieldChanged || !string.Equals(lastAutoFieldHelpText, helpText, StringComparison.Ordinal))
    {
      lastAutoFieldHelpText = helpText;
      AutomationProperties.SetHelpText(field, helpText);
    }

    var validationState = ValidationState;
    if (fieldChanged || lastAutoFieldState != validationState)
    {
      lastAutoFieldState = validationState;
      AutomationProperties.SetItemStatus(field, validationState switch
      {
        FsusFormValidationState.Validating => "validating",
        FsusFormValidationState.Success => "valid",
        FsusFormValidationState.Error => "invalid",
        _ => "none",
      });
    }
  }

  private static ValueTask<T> OnUiThreadAsync<T>(Func<T> action)
  {
    if (!ShouldInvokeOnDispatcher())
    {
      return ValueTask.FromResult(action());
    }

    return InvokeOnDispatcherAsync(action);
  }

  private static async ValueTask<T> InvokeOnDispatcherAsync<T>(Func<T> action) =>
    await Dispatcher.UIThread.InvokeAsync(action);

  private static ValueTask<T> OnUiThreadAsync<T>(Func<ValueTask<T>> action)
  {
    if (!ShouldInvokeOnDispatcher())
    {
      return action();
    }

    return PostOnDispatcherAsync(action);
  }

  private static async ValueTask<T> PostOnDispatcherAsync<T>(Func<ValueTask<T>> action)
  {
    var completion = new TaskCompletionSource<T>(
      TaskCreationOptions.RunContinuationsAsynchronously);
    Dispatcher.UIThread.Post(async () =>
    {
      try
      {
        completion.SetResult(await action());
      }
      catch (Exception exception)
      {
        completion.SetException(exception);
      }
    });

    return await completion.Task;
  }

  private static ValueTask OnUiThreadAsync(Action action)
  {
    if (!ShouldInvokeOnDispatcher())
    {
      action();
      return ValueTask.CompletedTask;
    }

    return InvokeOnDispatcherAsync(action);
  }

  private static async ValueTask InvokeOnDispatcherAsync(Action action) =>
    await Dispatcher.UIThread.InvokeAsync(action);

  private static bool ShouldInvokeOnDispatcher() =>
    !Dispatcher.UIThread.CheckAccess() &&
    Application.Current?.ApplicationLifetime is not null;
}
