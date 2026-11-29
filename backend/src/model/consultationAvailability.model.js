import mongoose from "mongoose";

const consultationAvailabilitySchema = new mongoose.Schema(
  {
    key: {
      type: String,
      default: "global",
      unique: true,
      immutable: true,
    },
    availableDays: {
      type: [Number],
      enum: [0, 1, 2, 3, 4, 5, 6],
      default: [0, 1, 2, 3, 4, 5, 6],
    },
    unavailableDates: {
      type: [String],
      default: [],
    },
  },
  { timestamps: true },
);

export default mongoose.model("ConsultationAvailability", consultationAvailabilitySchema);
