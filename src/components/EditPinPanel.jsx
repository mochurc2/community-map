import BubbleSelector from "./BubbleSelector";
import EmojiSelector from "./EmojiSelector";
import LocationSearchBar from "./LocationSearchBar";
import { CONTACT_PLACEHOLDERS, EMOJI_CHOICES, MAX_AGE, MIN_AGE } from "../constants/constants";
import { defaultExpiryDate, todayDateInput } from "../util";

export default function EditPinPanel({
  form,
  setForm,
  locationLabel,
  locationDetails,
  bubbleOptions,
  contactOptionList,
  contactErrors = {},
  interestOptionsForForm,
  selectedBaseEmoji,
  skinToneOptions = [],
  hasSkinToneOptions = false,
  onAddInterest,
  handleChange,
  handleContactChannels,
  handleContactInput,
  handleGenderChange,
  handleEmojiSelect,
  handleSubmit,
  handleDelete,
  loading,
  submitting,
  error,
  success,
  fatalError,
  hasCompleted,
  completionMessage,
  hasAdminEmail,
  willRequireModeration = true,
  initialPin,
  panelPlacement = "side",
  onStartPickLocation = null,
  onSelectPlace = null,
}) {
  const orderedContactOptions = contactOptionList || bubbleOptions?.contact_methods || [];

  const setSeeking = (value) => setForm((prev) => ({ ...prev, seeking: value }));
  const setInterests = (value) => setForm((prev) => ({ ...prev, interest_tags: value }));
  const finalMessage =
    completionMessage || success || "Your edits have been saved. Your pin is now pending review.";
  const ageNumber = Number(form.age);
  const showAgeWarning =
    form.age !== "" && (Number.isNaN(ageNumber) || ageNumber < MIN_AGE || ageNumber > MAX_AGE);
  const minExpiryDate = todayDateInput();

  if (fatalError) {
    return (
      <div className="panel-body">
        <p className="status error">{fatalError}</p>
      </div>
    );
  }

  if (hasCompleted) {
    return (
      <div className="panel-body">
        <p className="status success">{finalMessage}</p>
      </div>
    );
  }

  return (
    <div className="panel-body">
      <div className="panel-section">
        <p className="muted">
          Edit your pin. Changes to location, icon, age, gender, interested in, or delete date apply
          immediately; changes to nickname, interests, contact info, or note require moderator
          approval.
        </p>
        <div className="label location-label" style={{ marginTop: "0.35rem" }}>
          <div className="label-heading">
            <span>Location</span>
            <p className="helper-text label-helper">
              {panelPlacement === "bottom"
                ? "Move your pin on the map if needed. New spots are randomized within ~1,500 ft to protect your privacy."
                : "Tap the map to adjust. If you pick a new spot, we will randomize within ~1,500 ft to protect your privacy; otherwise your pin stays where it is."}
            </p>
          </div>
          <div className="location-chip-row">
            <span className="location-chip">{locationLabel}</span>
            <span className="location-chip subdued">{locationDetails}</span>
          </div>
          {panelPlacement === "side" && onSelectPlace && (
            <LocationSearchBar
              inlineResults
              onSelectPlace={onSelectPlace}
              placeholder="Jump map to city or place..."
            />
          )}
          {panelPlacement === "bottom" && onStartPickLocation && (
            <button
              type="button"
              className="ghost-button"
              onClick={onStartPickLocation}
              style={{
                display: "inline-flex",
                width: "fit-content",
                padding: "0.45rem 0.75rem",
                fontSize: "0.85rem",
                marginTop: "0.25rem",
              }}
            >
              Move pin on map
            </button>
          )}
        </div>
        {loading && <p className="status muted">Loading pin…</p>}
      </div>

      {!loading && (
        <form onSubmit={handleSubmit} className="form-grid compact">
          <EmojiSelector
            emojis={EMOJI_CHOICES}
            selectedIcon={form.icon}
            selectedBaseEmoji={selectedBaseEmoji}
            onSelect={handleEmojiSelect}
            skinToneOptions={skinToneOptions}
            hasSkinToneOptions={hasSkinToneOptions}
          />

          <label className="label">
            <div className="label-heading">
              <span>Nickname</span>
            </div>
            <p className="helper-text label-helper">Required. Up to 12 characters.</p>
            <input
              type="text"
              name="nickname"
              value={form.nickname}
              onChange={handleChange}
              className="input"
              maxLength={12}
              required
            />
          </label>

          <label className="label">
            <div className="label-heading">
              <span>Age</span>
            </div>
            <p className="helper-text label-helper">Required. Enter a number between 18 and 120.</p>
            <input
              type="number"
              name="age"
              value={form.age}
              onChange={handleChange}
              className="input"
              min={MIN_AGE}
              max={MAX_AGE}
              required
            />
            {showAgeWarning && (
              <span className="field-error">Enter an age between {MIN_AGE} and {MAX_AGE}.</span>
            )}
          </label>

          <BubbleSelector
            label="Gender"
            helper="Required. Select all that apply."
            options={bubbleOptions.gender_identity}
            multiple
            value={form.genders}
            onChange={handleGenderChange}
          />

          <BubbleSelector
            label="Interested in"
            helper="Optional. Select all that apply."
            options={bubbleOptions.seeking}
            multiple
            value={form.seeking}
            onChange={setSeeking}
          />

          <BubbleSelector
            label="Interests and looking for"
            helper="Required. Select ALL that apply because interests are used for filtering and finding users. You must select at least 3 to continue."
            options={interestOptionsForForm}
            multiple
            value={form.interest_tags}
            onChange={setInterests}
            onAddOption={onAddInterest}
            allowCustom
            prioritizeSelected
            showHiddenCount
            footnote="Custom interests are subject to moderation and may not appear until they are approved."
          />

          <label className="label">
            <div className="label-heading">
              <span>Short note</span>
            </div>
            <p className="helper-text label-helper">
              Anything you want others to know. Your note is subject to moderation.
            </p>
            <textarea
              name="note"
              value={form.note}
              onChange={handleChange}
              rows={3}
              maxLength={250}
              className="input"
            />
            <span className="helper-text">{form.note.length}/250</span>
          </label>

          <div className="contact-section">
            <BubbleSelector
              label="Contact info"
              helper="Select channels to edit. Provide at least one contact method."
              options={orderedContactOptions}
              multiple
              value={form.contact_channels}
              onChange={handleContactChannels}
              showHiddenCount
            />

            {form.contact_channels.length > 0 && (
              <div className="contact-grid">
                {form.contact_channels.map((channel) => {
                  const contactError = contactErrors[channel];
                  return (
                    <label key={channel} className="label">
                      {channel}
                      <input
                        type="text"
                        className="input"
                        value={form.contact_methods[channel] || ""}
                        onChange={(e) => handleContactInput(channel, e.target.value)}
                        placeholder={CONTACT_PLACEHOLDERS[channel] || "Add handle or link"}
                      />
                      {contactError && <span className="field-error">{contactError}</span>}
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <label className="label">
            <div className="label-heading">
              <span>Admin email</span>
              {!hasAdminEmail && <span className="pill required">Required</span>}
            </div>
            <p className="helper-text label-helper">
              {hasAdminEmail
                ? "Optional. Change this to send a new private edit/delete link; the current link will stop working."
                : "Required. We will email your private edit/delete link here."}
            </p>
            <input
              type="email"
              name="admin_email"
              value={form.admin_email}
              onChange={handleChange}
              className="input"
              placeholder="you@example.com"
              required={!hasAdminEmail}
            />
          </label>

          <div className="delete-row">
            <label className="label">
              <div className="label-heading">
                <span>Delete pin after</span>
              </div>
              <p className="helper-text label-helper">
                Set a new expiry. We’ll remove it at 11:59 PM that date.
              </p>
              <div className="input-with-icon">
                <input
                  type="date"
                  className="input"
                  value={form.expires_at}
                  min={minExpiryDate}
                  disabled={form.never_delete}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      expires_at: e.target.value,
                    }))
                  }
                />
              </div>
            </label>

            <label className="checkbox-label below-date">
              <input
                type="checkbox"
                checked={form.never_delete}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    never_delete: e.target.checked,
                    expires_at: e.target.checked ? "" : prev.expires_at || defaultExpiryDate(),
                  }))
                }
              />
              <span>Never delete</span>
            </label>
          </div>

          {error && <p className="status error">{error}</p>}
          {success && <p className="status success">{success}</p>}
          {initialPin?.status === "approved" && !willRequireModeration ? (
            <p className="status success" style={{ margin: 0 }}>
              These updates apply immediately without needing moderator re-approval.
            </p>
          ) : (
            <p className="status warning" style={{ margin: 0 }}>
              {initialPin?.status === "approved"
                ? "Changes to nickname, interests, note, or contact info will send your pin back to pending review."
                : "Saving will keep your pin in the moderation queue until reviewed."}
            </p>
          )}

          <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
            <button type="submit" disabled={submitting} className="primary">
              {submitting ? "Saving..." : "Save changes"}
            </button>
            <button
              type="button"
              className="danger"
              onClick={handleDelete}
              disabled={submitting}
            >
              Delete pin
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
