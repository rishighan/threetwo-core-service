const mongoose = require("mongoose");

const SettingsV2Schema = new mongoose.Schema(
	{
		_id: String,
		schemaVersion: Number,
		version: { type: Number, default: 0 },
		values: { type: mongoose.Schema.Types.Mixed, default: {} },
		meta: { type: mongoose.Schema.Types.Mixed, default: {} },
	},
	{ collection: "settings_v2", minimize: false, strict: false }
);

/** Append-only: key, timestamp and action only. Never setting values. */
const SettingsAuditSchema = new mongoose.Schema(
	{
		key: { type: String, required: true },
		at: { type: Date, required: true },
		action: { type: String, enum: ["set", "reset"], required: true },
	},
	{ collection: "settings_audit", versionKey: false }
);

export const SettingsV2Model = mongoose.model("SettingsV2", SettingsV2Schema);
export const SettingsAuditModel = mongoose.model("SettingsAudit", SettingsAuditSchema);
